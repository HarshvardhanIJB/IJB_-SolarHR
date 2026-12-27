import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import { orgs, roleAssignments, roles, ruleFieldProvenance, ruleVersions } from '@solarhr/db';
import { createTestDatabase } from '@solarhr/db/testing';
import {
  AccessDeniedError,
  approveRequest,
  getEnv,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { stableStringify, type FieldValue, type Scope } from '@solarhr/rules';
import { STATUTORY_PACKS, STATUTORY_VERSIONS } from '@solarhr/rules/packs';
import {
  buildTableSpec,
  clearRuleBookCache,
  compareVersions,
  createDraft,
  dryRunTable,
  exportPackFile,
  exportTable,
  getPackView,
  getPin,
  getVersionDetail,
  importPackFile,
  packChangeLog,
  payrollBlockers,
  recordPin,
  reopenField,
  type RuleRefusedError,
  ruleRepository,
  saveDraft,
  seedStatutoryRules,
  signoffQueue,
  submitDraft,
  tableFields,
  tableTemplate,
  testFormula,
  uploadTableDraft,
  verifyField,
  whatChangedSince,
  withdrawDraft,
  type VersionSummary,
} from './index';

const gate = await databaseTestGate();
const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );
const MH: Scope = { country: 'IN', state: 'MH' };
const KA: Scope = { country: 'IN', state: 'KA' };
const GJ: Scope = { country: 'IN', state: 'GJ' };

async function workbook(headers: string[], rows: (string | number | undefined)[][]) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Table');
  ws.addRow(headers);
  for (const row of rows) ws.addRow(row);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

describe.skipIf(!gate.available)('rules studio (database)', () => {
  let t: SeededTestDatabase;
  const as = async <R>(key: string, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, await t.actor(key), work);
  const inForce = (pack: string, scope: Scope, date: string) =>
    as('admin', async (s) => {
      const view = await getPackView(s, pack, date, scope);
      return view.resolved.version as VersionSummary;
    });
  const decide = async (draftId: string, approver: string) => {
    const detail = await as(approver, (s) => getVersionDetail(s, draftId));
    await as(approver, (s) => approveRequest(s, detail.request!.id));
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
  });
  afterAll(() => t?.drop());

  it('sign-off: the person who changed a value cannot verify it; a version is verified only when every field is', async () => {
    const lwf = await inForce('lwf', MH, '2026-06-15');
    // The maker holds both manage and verify; the second person is the administrator.
    const draft = await as('hradmin', (s) =>
      createDraft(s, {
        mode: 'new_effective',
        baseVersionId: lwf.id,
        effectiveFrom: '2027-01-01',
        changeNote: 'Test',
      }),
    );
    const saved = await as('hradmin', (s) =>
      saveDraft(s, draft.id, { values: { employee_amount: { kind: 'money', paise: '3000' } } }),
    );
    expect(saved.ok).toBe(true);
    await as('hradmin', (s) => submitDraft(s, draft.id));
    // Alone among hr_admins, the maker is passed over and the step falls back to the admin role.
    await decide(draft.id, 'admin');

    const version = await as('admin', (s) => getVersionDetail(s, draft.id));
    expect(version.status).toBe('approved');
    expect(version.verified).toBe(false);
    const changed = version.fields.find((f) => f.field === 'employee_amount')!;
    expect(changed.enteredByName).toBe('Kavita Demo-Rao');
    expect(changed.verification).toBe('unverified');
    expect(version.unverifiedCount).toBe(version.fields.length);

    // The one who entered it cannot sign it off.
    const own = await as('hradmin', (s) =>
      errorOf(verifyField(s, { versionId: draft.id, field: 'employee_amount', note: 'checked' })),
    );
    expect(own).toBeInstanceOf(AccessDeniedError);
    expect((own as AccessDeniedError).code).toBe('errors.rules.cannotVerifyOwn');
    // ... and the database refuses it even if a caller skipped the service.
    const [prov] = await t.client.db
      .select()
      .from(ruleFieldProvenance)
      .where(
        and(
          eq(ruleFieldProvenance.versionId, draft.id),
          eq(ruleFieldProvenance.field, 'employee_amount'),
        ),
      );
    const direct = await errorOf(
      t.client.db
        .update(ruleFieldProvenance)
        .set({ verification: 'verified', verifiedBy: prov!.enteredBy, verifiedAt: new Date() })
        .where(eq(ruleFieldProvenance.id, prov!.id)),
    );
    expect(String((direct as Error | undefined)?.cause ?? direct)).toMatch(/cannot verify it/);
    // A note is required; people without the permission cannot verify at all.
    const noNote = await as('admin', (s) =>
      errorOf(verifyField(s, { versionId: draft.id, field: 'employee_amount', note: ' ' })),
    );
    expect(noNote).toBeDefined();
    const payroll = await as('payroll', (s) =>
      errorOf(verifyField(s, { versionId: draft.id, field: 'applies', note: 'checked' })),
    );
    expect(payroll).toBeInstanceOf(AccessDeniedError);

    // The version cannot be marked verified while fields are open (database guard).
    const early = await errorOf(
      t.client.db.update(ruleVersions).set({ verified: true }).where(eq(ruleVersions.id, draft.id)),
    );
    expect(String((early as Error | undefined)?.cause ?? early)).toMatch(/not verified/);

    // Walk through the queue: all but the changed field by the maker, the changed one by the second person.
    const first = await as('admin', (s) =>
      verifyField(s, {
        versionId: draft.id,
        field: 'employee_amount',
        note: 'Matches the notification',
        source: {
          title: 'Maharashtra LWF notification (reviewed)',
          url: 'https://example.invalid/lwf',
          kind: 'primary',
        },
      }),
    );
    expect(first.field.sources[0]!.title).toMatch(/reviewed/);
    expect(first.field.verifiedByName).toBe('Meera Demo-Kulkarni');
    const again = await as('admin', (s) =>
      errorOf(verifyField(s, { versionId: draft.id, field: 'employee_amount', note: 'again' })),
    );
    expect(again).toBeDefined();

    const blockersBefore = await as('hradmin', (s) =>
      payrollBlockers(s, { state: 'MH', asOf: '2027-02-01' }),
    );
    expect(blockersBefore.find((b) => b.packKey === 'lwf')!.status).toBe('unverified');
    expect(blockersBefore.find((b) => b.packKey === 'minimum_wage')!.status).toBe('no_rule');

    const queue = await as('hradmin', (s) => signoffQueue(s, draft.id));
    expect(queue.queue.length).toBe(version.fields.length - 1);
    // The maker created the version, so verifies none of it, unchanged fields included.
    expect(queue.queue.some((f) => f.canVerify)).toBe(false);
    const unchanged = await as('hradmin', (s) =>
      errorOf(verifyField(s, { versionId: draft.id, field: 'applies', note: 'checked' })),
    );
    expect((unchanged as AccessDeniedError).code).toBe('errors.rules.cannotVerifyOwnVersion');
    let last;
    for (const [i, item] of queue.queue.entries()) {
      last = await as('admin', (s) =>
        verifyField(s, { versionId: draft.id, field: item.field, note: `checked ${item.field}` }),
      );
      expect(last.versionVerified).toBe(i === queue.queue.length - 1);
    }
    expect(last!.remaining).toBe(0);
    const done = await as('admin', (s) => getVersionDetail(s, draft.id));
    expect(done.verified).toBe(true);

    // The "blocks payroll" answer follows.
    const after = await as('hradmin', (s) =>
      payrollBlockers(s, { state: 'MH', asOf: '2027-02-01' }),
    );
    expect(after.find((b) => b.packKey === 'lwf')).toMatchObject({
      status: 'verified',
      unverifiedFields: 0,
    });
    const blocking = after.filter((b) => b.status !== 'verified');
    expect(blocking.length).toBeGreaterThan(0);
    expect(blocking.some((b) => b.packKey === 'lwf')).toBe(false);
    // The older version is untouched and still unverified.
    expect(after.find((b) => b.packKey === 'lwf')!.versionKeys).toContain(draft.versionKey);
    const older = await as('hradmin', (s) =>
      payrollBlockers(s, { state: 'MH', asOf: '2026-06-15' }),
    );
    expect(older.find((b) => b.packKey === 'lwf')!.status).toBe('unverified');

    // Taking one back reopens the version.
    const reopened = await as('admin', (s) =>
      reopenField(s, { versionId: draft.id, field: 'applies', reason: 'Found a mistake' }),
    );
    expect(reopened.verified).toBe(false);
    expect(reopened.unverifiedCount).toBe(1);
    const lwfNow = await as('hradmin', (s) =>
      payrollBlockers(s, { state: 'MH', asOf: '2027-02-01' }),
    );
    expect(lwfNow.find((b) => b.packKey === 'lwf')!.status).toBe('unverified');
  });

  it('nobody who ever saved a version approves or verifies it, whoever saved after them', async () => {
    const lwf = await inForce('lwf', GJ, '2026-06-15');
    // A enters a value, B moves the version, A saves last.
    const draft = await as('hradmin', (s) =>
      createDraft(s, {
        mode: 'new_effective',
        baseVersionId: lwf.id,
        effectiveFrom: '2029-04-01',
        changeNote: 'Test',
      }),
    );
    await as('hradmin', (s) =>
      saveDraft(s, draft.id, { values: { employee_amount: { kind: 'money', paise: '4200' } } }),
    );
    const moved = await as('admin', (s) => saveDraft(s, draft.id, { effectiveFrom: '2029-05-01' }));
    expect(moved.ok).toBe(true);
    await as('hradmin', (s) => saveDraft(s, draft.id, { changeNote: 'Test, moved' }));
    await as('hradmin', (s) => submitDraft(s, draft.id));

    // B saved it once, so cannot decide it, though the version's columns no longer name them.
    const pending = await as('admin', (s) => getVersionDetail(s, draft.id));
    // Caught outside the transaction, as a screen would see it: the decision rolls back with it.
    const refused = await errorOf(as('admin', (s) => approveRequest(s, pending.request!.id)));
    expect((refused as RuleRefusedError).code).toBe('errors.rules.approverIsMaker');

    // A third person: the director, an HR administrator for the length of this test.
    await as('hradmin', (s) => withdrawDraft(s, draft.id));
    const [role] = await t.client.db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, t.orgId), eq(roles.key, 'hr_admin')));
    const [granted] = await t.client.db
      .insert(roleAssignments)
      .values({
        orgId: t.orgId,
        userId: t.userId('director'),
        roleId: role!.id,
        scopeType: 'all',
        effectiveFrom: '2020-01-01',
      })
      .returning({ id: roleAssignments.id });
    try {
      await as('hradmin', (s) => submitDraft(s, draft.id));
      await decide(draft.id, 'director');

      const version = await as('admin', (s) => getVersionDetail(s, draft.id));
      expect(version.status).toBe('approved');
      // The move kept the value's author.
      expect(version.fields.find((f) => f.field === 'employee_amount')!.enteredByName).toBe(
        'Kavita Demo-Rao',
      );
      const verify = (field: string) => (s: ScopedSession) =>
        verifyField(s, { versionId: draft.id, field, note: 'checked' });
      const code = async (who: string, field: string) =>
        ((await as(who, (s) => errorOf(verify(field)(s)))) as AccessDeniedError | undefined)?.code;
      expect(await code('hradmin', 'employee_amount')).toBe('errors.rules.cannotVerifyOwn');
      expect(await code('admin', 'employee_amount')).toBe('errors.rules.cannotVerifyOwnVersion');
      expect(await code('hradmin', 'applies')).toBe('errors.rules.cannotVerifyOwnVersion');
      expect(await code('admin', 'applies')).toBe('errors.rules.cannotVerifyOwnVersion');
      // The system is nobody's second person.
      const system = await withScope(t.client.db, systemActor(t.orgId), (s) =>
        errorOf(verify('applies')(s)),
      );
      expect((system as AccessDeniedError).code).toBe('errors.rules.verifyNeedsPerson');

      // The director approved it and saved nothing, so may verify it.
      const queue = await as('director', (s) => signoffQueue(s, draft.id));
      expect(queue.queue.every((f) => f.canVerify)).toBe(true);
      const done = await as('director', verify('employee_amount'));
      expect(done.field.verification).toBe('verified');
    } finally {
      await t.client.db.delete(roleAssignments).where(eq(roleAssignments.id, granted!.id));
    }
  });

  it('takes back the confirmation a verification gave when it is withdrawn', async () => {
    const pf = await inForce('pf', { country: 'IN' }, '2026-10-01');
    const { fields } = await as('admin', (s) => getVersionDetail(s, pf.id));
    const open = fields.find((f) => f.confidence !== 'primary_confirmed')!.field;
    const shipped = fields.find((f) => f.confidence === 'primary_confirmed')!.field;
    const verifyAndReopen = async (field: string, source?: { title: string }) => {
      const signed = await as('admin', (s) =>
        verifyField(s, {
          versionId: pf.id,
          field,
          note: 'checked',
          ...(source ? { source: { ...source, kind: 'primary' as const } } : {}),
        }),
      );
      const reopened = await as('admin', (s) =>
        reopenField(s, { versionId: pf.id, field, reason: 'Read it wrong.' }),
      );
      return [signed.field.confidence, reopened.fields.find((f) => f.field === field)!.confidence];
    };
    // Confirmed only by the verification: goes back to what the typed source alone supports.
    expect(await verifyAndReopen(open, { title: 'What I read' })).toEqual([
      'primary_confirmed',
      'assumed',
    ]);
    // Confirmed by its own citation before anybody verified it: stays.
    expect(await verifyAndReopen(shipped)).toEqual(['primary_confirmed', 'primary_confirmed']);
  });

  it('change log lists who changed what and when; whatChangedSince works against a recorded pin', async () => {
    const entries = await as('hradmin', (s) => packChangeLog(s, { packKey: 'lwf' }));
    const mh = entries.filter((e) => e.version.scope.state === 'MH');
    expect(mh.length).toBe(2);
    const latest = mh[0]!;
    expect(latest.version.effectiveFrom).toBe('2027-01-01');
    expect(latest.initial).toBe(false);
    expect(latest.changedByName).toBe('Kavita Demo-Rao');
    expect(latest.approvedByName).toBe('Meera Demo-Kulkarni');
    expect(latest.approvalRequestId).toBeTruthy();
    expect(latest.changes.map((c) => c.field)).toEqual(['employee_amount']);
    expect(latest.changes[0]).toMatchObject({
      before: { kind: 'money', paise: expect.any(String) },
      after: { kind: 'money', paise: '3000' },
    });
    expect(mh[1]!.initial).toBe(true);
    // A date window narrows it.
    const none = await as('hradmin', (s) =>
      packChangeLog(s, { packKey: 'lwf', from: '2099-01-01' }),
    );
    expect(none).toEqual([]);
    const today = new Date().toISOString().slice(0, 10);
    const recent = await as('hradmin', (s) =>
      packChangeLog(s, { packKey: 'lwf', from: today, to: today }),
    );
    expect(recent.some((e) => e.version.id === latest.version.id)).toBe(true);

    const cmp = await as('hradmin', (s) =>
      compareVersions(s, mh[1]!.version.id, latest.version.id),
    );
    expect(cmp.changes.map((c) => c.field)).toEqual(['employee_amount']);

    // A run pinned in December 2026 used the earlier version; what changed since January 2027?
    const pin = await as('payroll', async (s) => {
      const book = await ruleRepository(s).loadRuleBook();
      const session = book.session();
      session.resolve('lwf', { date: '2026-12-15', scope: MH });
      session.resolve('professional_tax', { date: '2026-12-15', scope: MH });
      return recordPin(s, {
        refType: 'payroll.run',
        refId: 'run-2026-12',
        pin: session.pin(),
        periodFrom: '2026-12-01',
        periodTo: '2026-12-31',
      });
    });
    const stored = await as('payroll', (s) => getPin(s, 'payroll.run', 'run-2026-12'));
    expect(stored!.pin).toEqual(pin.pin);
    const changed = await as('hradmin', (s) =>
      whatChangedSince(s, stored!.pin, { scope: MH, asOf: '2027-02-01' }),
    );
    expect(changed.map((c) => c.packKey)).toEqual(['lwf']);
    expect(changed[0]!.changes.map((c) => c.field)).toEqual(['employee_amount']);
    expect(changed[0]!.before[0]!.effectiveFrom).toBe(mh[1]!.version.effectiveFrom);
    expect(changed[0]!.after[0]!.effectiveFrom).toBe('2027-01-01');
    // As of a date inside the pinned period nothing changed.
    const same = await as('hradmin', (s) =>
      whatChangedSince(s, stored!.pin, { scope: MH, asOf: '2026-12-20' }),
    );
    expect(same).toEqual([]);
  });

  it('exports a pack as one file and imports it as drafts: invalid files change nothing, valid ones are checked and land as drafts', async () => {
    const file = await as('hradmin', (s) => exportPackFile(s, { packKeys: ['lwf'] }));
    expect(file.packs).toBe(1);
    const parsed = JSON.parse(file.json) as {
      format: string;
      bundle: { format: string; versions: { id: string }[] };
      provenance: Record<string, unknown>;
    };
    expect(parsed.format).toBe('solarhr.rules.file/1');
    expect(parsed.bundle.format).toBe('solarhr.rules/1');
    expect(parsed.bundle.versions.length).toBe(Object.keys(parsed.provenance).length);

    // Importing the same file changes nothing: every version is already there.
    const same = await as('hradmin', (s) => importPackFile(s, { json: file.json, commit: true }));
    expect(same.ok).toBe(true);
    expect(same.versions.every((v) => v.action === 'unchanged')).toBe(true);

    // A broken formula is reported against its version and field, and nothing is stored.
    const broken = JSON.parse(file.json);
    const target = broken.bundle.versions.find(
      (v: { id: string }) => v.id === 'lwf.IN-MH.2025-04-01',
    );
    target.values.contribution.components[0].formula = 'employee_amount +';
    const before = await t.client.db.select({ n: sql<number>`count(*)::int` }).from(ruleVersions);
    const bad = await as('hradmin', (s) =>
      importPackFile(s, { json: JSON.stringify(broken), commit: true }),
    );
    expect(bad.ok).toBe(false);
    expect(bad.committed).toBe(false);
    expect(bad.errors[0]).toMatchObject({ versionKey: 'lwf.IN-MH.2025-04-01' });
    expect(bad.errors[0]!.issue.field).toBe('contribution');
    expect(bad.errors[0]!.issue.line).toBe(1);
    const afterBad = await t.client.db.select({ n: sql<number>`count(*)::int` }).from(ruleVersions);
    expect(afterBad[0]!.n).toBe(before[0]!.n);
    const garbage = await as('hradmin', (s) =>
      importPackFile(s, { json: '{not json', commit: true }),
    );
    expect(garbage.ok).toBe(false);

    // A changed value becomes a draft correction; verification state in the file is ignored.
    const edited = JSON.parse(file.json);
    edited.bundle.versions.find(
      (v: { id: string }) => v.id === 'lwf.IN-MH.2025-04-01',
    ).values.employer_amount.paise = '7700';
    for (const field of Object.values(
      edited.provenance['lwf.IN-MH.2025-04-01'] as Record<
        string,
        { confidence: string; verification: { state: string } }
      >,
    )) {
      field.verification.state = 'verified';
      field.confidence = 'primary_confirmed';
    }
    const dry = await as('hradmin', (s) =>
      importPackFile(s, { json: JSON.stringify(edited), commit: false }),
    );
    expect(dry.ok && !dry.committed).toBe(true);
    expect(dry.versions.filter((v) => v.action === 'draft').length).toBe(1);
    const landed = await as('hradmin', (s) =>
      importPackFile(s, { json: JSON.stringify(edited), commit: true }),
    );
    expect(landed.committed).toBe(true);
    const draftEntry = landed.versions.find((v) => v.action === 'draft')!;
    expect(draftEntry.correction).toBe(true);
    const draft = await as('hradmin', (s) => getVersionDetail(s, draftEntry.draftId!));
    expect(draft.status).toBe('draft');
    expect(draft.verified).toBe(false);
    expect(draft.fields.every((f) => f.verification === 'unverified')).toBe(true);
    expect(draft.origin).toBe('bundle');
    // The change shows against what it corrects.
    const field = draft.fields.find((f) => f.field === 'employer_amount')!;
    expect(field.value).toEqual({ kind: 'money', paise: '7700' });
    // A file cannot confirm a value it changes.
    expect(field.confidence).toBe('assumed');
    // It is live only after approval: nothing changed in force.
    expect((await inForce('lwf', MH, '2026-06-15')).id).not.toBe(draft.id);
    // A user without the manage permission cannot import.
    const denied = await as('hrexec', (s) =>
      errorOf(importPackFile(s, { json: file.json, commit: false })),
    );
    expect(denied).toBeInstanceOf(AccessDeniedError);
  });

  it('round-trips a whole pack into an empty organisation as drafts that approve to the same rules', async () => {
    const file = await as('admin', (s) =>
      exportPackFile(s, { packKeys: ['pf', 'wages_definition'] }),
    );
    const other = await createTestDatabase(getEnv().DATABASE_URL);
    try {
      const [org] = await other.client.db
        .insert(orgs)
        .values({ slug: 'other', name: 'Other (invented)', timezone: 'Asia/Kolkata' })
        .returning({ id: orgs.id });
      const actor = systemActor(org!.id);
      const report = await withScope(other.client.db, actor, (s) =>
        importPackFile(s, { json: file.json, commit: true }),
      );
      expect(report.committed).toBe(true);
      expect(report.packs.every((p) => p.action === 'new')).toBe(true);
      const wanted = STATUTORY_VERSIONS.filter((v) =>
        ['pf', 'wages_definition'].some((k) => v.packKey === k || v.packKey === `${k}:regime`),
      );
      expect(report.versions.length).toBe(wanted.length);
      expect(report.versions.every((v) => v.action === 'draft' && v.draftId)).toBe(true);
      // Nothing resolves until approved; approving is the approval engine's job, here a direct status change.
      const empty = await withScope(other.client.db, actor, (s) =>
        getPackView(s, 'pf', '2026-10-01', { country: 'IN' }),
      );
      expect(empty.resolved.version).toBeNull();
      await other.client.db.execute(
        sql`update rule_versions set status = 'approved' where org_id = ${org!.id}`,
      );
      clearRuleBookCache(org!.id);
      const again = await withScope(other.client.db, actor, (s) =>
        exportPackFile(s, { packKeys: ['pf', 'wages_definition'] }),
      );
      const a = JSON.parse(file.json).bundle.versions as {
        id: string;
        values: unknown;
        status: string;
      }[];
      const b = JSON.parse(again.json).bundle.versions as typeof a;
      expect(b.length).toBe(a.length);
      const byId = new Map(a.map((v) => [v.id, v]));
      for (const v of b)
        expect(stableStringify(v.values)).toBe(stableStringify(byId.get(v.id)!.values));
      const view = await withScope(other.client.db, actor, (s) =>
        getPackView(s, 'pf', '2026-10-01', { country: 'IN' }),
      );
      expect(view.resolved.version?.versionKey).toBe('pf.IN.2026-09-17');
      // Provenance travelled; verification did not.
      const [p] = await other.client.db
        .select({
          n: sql<number>`count(*) filter (where verification = 'verified')::int`,
          m: sql<number>`count(*) filter (where sources <> '[]'::jsonb)::int`,
        })
        .from(ruleFieldProvenance);
      expect(p!.n).toBe(0);
      expect(p!.m).toBeGreaterThan(0);
    } finally {
      await other.drop();
    }
  });

  it('uploads a professional-tax slab table from Excel: row-level errors, exact paise, then a draft that a second person approves', async () => {
    const pack = STATUTORY_PACKS.find((p) => p.key === 'professional_tax')!;
    expect(tableFields(pack).map((f) => f.name)).toEqual(['slabs_general', 'slabs_women', 'due']);
    const field = tableFields(pack)[0]!;
    const spec = buildTableSpec(pack, field);
    const headers = spec.columns.map((c) => c.header);
    expect(headers).toEqual(['Up to (₹)', 'Amount (₹)', 'Month overrides']);

    const tpl = await as('payroll', (s) =>
      tableTemplate(s, { packKey: 'professional_tax', field: 'slabs_general' }),
    );
    expect(tpl.fileName).toMatch(/template\.xlsx$/);
    const noRights = await as('hrexec', (s) =>
      errorOf(tableTemplate(s, { packKey: 'professional_tax', field: 'slabs_general' })),
    );
    expect(noRights).toBeInstanceOf(AccessDeniedError);

    // Problems come back by row and column, with an annotated workbook.
    const bad = await workbook(headers, [
      [7500, 0],
      [5000, 'abc'],
      [undefined, 200, '13=300'],
      [20000, 250],
    ]);
    const report = await as('payroll', (s) =>
      dryRunTable(s, {
        packKey: 'professional_tax',
        field: 'slabs_general',
        fileName: 'ka.xlsx',
        bytes: bad,
      }),
    );
    expect(report.ok).toBe(false);
    expect(report.value).toBeNull();
    expect(report.annotatedBase64).toBeTruthy();
    const at = (row: number, column: string) =>
      report.errors.find((e) => e.row === row && e.column === column);
    expect(at(3, 'value')?.message).toMatch(/amount in rupees/i);
    expect(at(4, 'overrides')?.message).toMatch(/not between 1 and 12/);
    expect(report.errors.some((e) => /last row|open-ended/i.test(e.message))).toBe(true);

    // Increasing bounds are checked across rows too.
    const unordered = await workbook(headers, [
      [7500, 0],
      [5000, 175],
      [undefined, 200],
    ]);
    const r2 = await as('payroll', (s) =>
      dryRunTable(s, {
        packKey: 'professional_tax',
        field: 'slabs_general',
        fileName: 'ka.xlsx',
        bytes: unordered,
      }),
    );
    expect(r2.ok).toBe(false);
    expect(r2.errors.find((e) => e.row === 3 && e.column === 'upTo')?.message).toMatch(/increase/i);

    // A clean sheet: rupees on the sheet, integer paise in storage.
    const clean = await workbook(headers, [
      [7500, 0],
      ['12345.67', '175.5'],
      [undefined, 210, '2=310.50'],
    ]);
    const ok = await as('payroll', (s) =>
      dryRunTable(s, {
        packKey: 'professional_tax',
        field: 'slabs_general',
        fileName: 'ka.xlsx',
        bytes: clean,
      }),
    );
    expect(ok.ok).toBe(true);
    const expected: FieldValue = {
      kind: 'slabs',
      mode: 'flat',
      basis: 'money',
      result: 'money',
      rows: [
        { upTo: '750000', value: '0' },
        { upTo: '1234567', value: '17550' },
        { upTo: null, value: '21000', monthOverrides: [{ month: 2, value: '31050' }] },
      ],
    };
    expect(stableStringify(ok.value)).toBe(stableStringify(expected));

    const ka = await inForce('professional_tax', KA, '2026-06-15');
    const result = await as('payroll', (s) =>
      uploadTableDraft(s, {
        packKey: 'professional_tax',
        field: 'slabs_general',
        baseVersionId: ka.id,
        effectiveFrom: '2027-04-01',
        fileName: 'ka.xlsx',
        bytes: clean,
        changeNote: 'Budget 2027',
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.status).toBe('draft');
    expect(result.draft.fields.find((f) => f.field === 'slabs_general')!.sources[0]!.title).toMatch(
      /ka\.xlsx/,
    );
    // Nothing live changed; the draft goes through the same approval as any edit.
    expect((await inForce('professional_tax', KA, '2027-05-01')).id).toBe(ka.id);
    await as('payroll', (s) => submitDraft(s, result.draft.id));
    const makerTries = await as('payroll', async (s) =>
      errorOf(approveRequest(s, (await getVersionDetail(s, result.draft.id)).request!.id)),
    );
    expect(makerTries).toBeInstanceOf(AccessDeniedError);
    await decide(result.draft.id, 'hradmin');
    const old = await inForce('professional_tax', KA, '2027-03-31');
    const fresh = await inForce('professional_tax', KA, '2027-04-01');
    expect(old.id).toBe(ka.id);
    expect(fresh.id).toBe(result.draft.id);
    const fresh2 = await as('admin', (s) => getVersionDetail(s, fresh.id));
    expect(stableStringify(fresh2.fields.find((f) => f.field === 'slabs_general')!.value)).toBe(
      stableStringify(expected),
    );
    const oldDetail = await as('admin', (s) => getVersionDetail(s, old.id));
    expect(
      stableStringify(oldDetail.fields.find((f) => f.field === 'slabs_general')!.value),
    ).not.toBe(stableStringify(expected));

    // The current table downloads in the same layout and uploads back as the same table.
    const exported = await as('hradmin', (s) =>
      exportTable(s, { versionId: fresh.id, field: 'slabs_general' }),
    );
    expect(exported.rows).toBe(3);
    const roundTrip = await as('payroll', (s) =>
      dryRunTable(s, {
        packKey: 'professional_tax',
        field: 'slabs_general',
        fileName: 'again.xlsx',
        bytes: new Uint8Array(Buffer.from(exported.contentBase64, 'base64')),
      }),
    );
    expect(roundTrip.ok).toBe(true);
    expect(stableStringify(roundTrip.value)).toBe(stableStringify(expected));

    // A sheet with problems stores nothing.
    const drafts = await t.client.db
      .select({ n: sql<number>`count(*)::int` })
      .from(ruleVersions)
      .where(eq(ruleVersions.status, 'draft'));
    const refused = await as('payroll', (s) =>
      uploadTableDraft(s, {
        packKey: 'professional_tax',
        field: 'slabs_general',
        baseVersionId: ka.id,
        effectiveFrom: '2027-06-01',
        fileName: 'bad.xlsx',
        bytes: bad,
      }),
    );
    expect(refused.ok).toBe(false);
    const after = await t.client.db
      .select({ n: sql<number>`count(*)::int` })
      .from(ruleVersions)
      .where(eq(ruleVersions.status, 'draft'));
    expect(after[0]!.n).toBe(drafts[0]!.n);
    // Dates that overlap an approved version come back as a field problem, not an exception.
    const overlap = await as('payroll', (s) =>
      uploadTableDraft(s, {
        packKey: 'professional_tax',
        field: 'slabs_general',
        baseVersionId: fresh.id,
        effectiveFrom: '2027-04-01',
        effectiveTo: '2027-12-31',
        fileName: 'ka.xlsx',
        bytes: clean,
        scope: KA,
      }),
    );
    expect(overlap.ok).toBe(false);
    if (!overlap.ok) expect(overlap.issues.some((i) => i.code === 'overlap')).toBe(true);
  });

  it('tests a formula against the live rules: result with explain steps, or diagnostics with line and column', async () => {
    const run = (inputs: Record<string, string | boolean>, source?: string, date = '2026-06-15') =>
      as('hradmin', (s) =>
        testFormula(s, {
          packKey: 'professional_tax',
          field: 'amount',
          ...(source ? { source } : {}),
          inputs,
          date,
          scope: MH,
        }),
      );
    const current = await as('hradmin', async (s) => {
      const view = await getPackView(s, 'professional_tax', '2026-06-15', MH);
      const detail = await getVersionDetail(s, view.resolved.version!.id);
      return (detail.fields.find((f) => f.field === 'amount')!.value as { source: string }).source;
    });
    const result = await run({ basis_amount: '30000', is_woman: false, exempt: false }, current);
    expect(result.ok).toBe(true);
    if (result.ok && result.kind === 'formula') {
      expect(result.value).toBe('₹175.00'.replace('175', '200'));
      expect(result.steps.length).toBeGreaterThan(1);
      expect(result.steps.some((x) => x.rule?.startsWith('professional_tax.slabs_general'))).toBe(
        true,
      );
      expect(result.versionIds.length).toBeGreaterThan(0);
    }
    const february = await run(
      { basis_amount: '30000', is_woman: false, exempt: false },
      current,
      '2026-02-10',
    );
    expect(february.ok && february.kind === 'formula' && february.value).toBe('₹300.00');
    const womanLow = await run({ basis_amount: '20000', is_woman: true, exempt: false }, current);
    expect(womanLow.ok && womanLow.kind === 'formula' && womanLow.value).toBe('₹0.00');

    const broken = await run(
      { basis_amount: '30000', is_woman: false, exempt: false },
      'if(true, 1',
    );
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.issues[0]).toMatchObject({ field: 'amount', line: 1 });
    const wrongType = await run(
      { basis_amount: '30000', is_woman: false, exempt: false },
      'basis_amount * 2',
    );
    expect(wrongType.ok).toBe(false);
    const badInput = await run({ basis_amount: 'abc', is_woman: false, exempt: false }, current);
    expect(badInput.ok).toBe(false);
    if (!badInput.ok) expect(badInput.issues[0]!.field).toBe('input.basis_amount');
    // Read-only: nobody without the read permission can run it, and nothing was stored.
    const denied = await as('employee', (s) =>
      errorOf(
        testFormula(s, {
          packKey: 'professional_tax',
          field: 'amount',
          source: current,
          inputs: {},
          date: '2026-06-15',
          scope: MH,
        }),
      ),
    );
    expect(denied).toBeInstanceOf(AccessDeniedError);
  });

  it('a real site: a shipped value is verified only by two different people', async () => {
    await t.client.db.update(orgs).set({ requireVerifiedRules: true }).where(eq(orgs.id, t.orgId));
    try {
      const [seed] = await t.client.db
        .select({ id: ruleVersions.id })
        .from(ruleVersions)
        .where(
          and(
            eq(ruleVersions.orgId, t.orgId),
            eq(ruleVersions.origin, 'seed'),
            eq(ruleVersions.status, 'approved'),
            eq(ruleVersions.verified, false),
          ),
        )
        .limit(1);
      const [prov] = await t.client.db
        .select({ field: ruleFieldProvenance.field })
        .from(ruleFieldProvenance)
        .where(
          and(
            eq(ruleFieldProvenance.versionId, seed!.id),
            eq(ruleFieldProvenance.verification, 'unverified'),
          ),
        )
        .limit(1);
      const input = { versionId: seed!.id, field: prov!.field, note: 'checked against the Act' };
      await as('hradmin', (s) => verifyField(s, input));
      const fieldState = async () =>
        (await as('hradmin', (s) => getVersionDetail(s, seed!.id))).fields.find(
          (f) => f.field === prov!.field,
        )!.verification;
      expect(await fieldState()).toBe('unverified');
      const again = await errorOf(as('hradmin', (s) => verifyField(s, input)));
      expect(again).toBeInstanceOf(AccessDeniedError);
      expect((again as AccessDeniedError).code).toBe('errors.rules.secondVerifierNeeded');
      await as('admin', (s) => verifyField(s, input));
      expect(await fieldState()).toBe('verified');
    } finally {
      await t.client.db
        .update(orgs)
        .set({ requireVerifiedRules: false })
        .where(eq(orgs.id, t.orgId));
    }
  });

  it('reads any value as of any date and scope (staff with the read permission see the same answer)', async () => {
    const early = await as('director', (s) => getPackView(s, 'lwf', '2025-06-01', MH));
    const late = await as('director', (s) => getPackView(s, 'lwf', '2027-06-01', MH));
    expect(early.resolved.version!.effectiveFrom).toBe('2025-04-01');
    expect(late.resolved.version!.effectiveFrom).toBe('2027-01-01');
    expect(early.versions.length).toBeGreaterThan(5);
    const nowhere = await as('director', (s) =>
      getPackView(s, 'lwf', '2025-06-01', { country: 'IN', state: 'ZZ' }),
    );
    expect(nowhere.resolved).toMatchObject({ version: null, reason: 'no_rule' });
    void ruleRepository;
  });
});
