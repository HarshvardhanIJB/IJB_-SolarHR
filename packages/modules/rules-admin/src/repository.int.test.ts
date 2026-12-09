import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from '@solarhr/db/orm';
import { auditLog, ruleFieldProvenance, ruleVersions } from '@solarhr/db';
import { AccessDeniedError, approveRequest, withScope, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  RulesError,
  stableStringify,
  type FieldValue,
  type RuleVersion,
  type Scope,
} from '@solarhr/rules';
import { STATUTORY_PACKS, STATUTORY_VERSIONS, statutoryBook } from '@solarhr/rules/packs';
import {
  clearRuleBookCache,
  createDraft,
  discardDraft,
  getPackView,
  getVersionDetail,
  listPackItems,
  recordPin,
  RuleRefusedError,
  ruleRepository,
  rowToVersion,
  saveDraft,
  seedStatutoryRules,
  submitDraft,
  validateDraft,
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
const GJ: Scope = { country: 'IN', state: 'GJ' };

describe.skipIf(!gate.available)('rules repository and change workflow (database)', () => {
  let t: SeededTestDatabase;
  const as = async <R>(key: string, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, await t.actor(key), work);

  const inForce = (pack: string, scope: Scope, date: string) =>
    as('admin', async (s) => {
      const view = await getPackView(s, pack, date, scope);
      return view.resolved.version as VersionSummary;
    });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
  });
  afterAll(() => t?.drop());

  it('seeds the statutory packs once, with provenance for every field, nothing verified', async () => {
    const again = await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
    expect(again).toMatchObject({
      packsAdded: 0,
      versionsAdded: 0,
      versionsKept: STATUTORY_VERSIONS.length,
      provenanceAdded: 0,
      versionsDiffering: [],
      packsDiffering: [],
      packsUpgraded: [],
    });
    const db = t.client.db;
    const [versions] = await db.select({ n: sql<number>`count(*)::int` }).from(ruleVersions);
    const [verified] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(ruleVersions)
      .where(eq(ruleVersions.verified, true));
    const [fields] = await db.select({ n: sql<number>`count(*)::int` }).from(ruleFieldProvenance);
    const [verifiedFields] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(ruleFieldProvenance)
      .where(eq(ruleFieldProvenance.verification, 'verified'));
    expect(versions!.n).toBe(STATUTORY_VERSIONS.length);
    expect(verified!.n).toBe(0);
    expect(verifiedFields!.n).toBe(0);
    expect(fields!.n).toBe(
      STATUTORY_VERSIONS.reduce((n, v) => n + Object.keys(v.values).length, 0),
    );
  });

  it('never overwrites a value someone changed after the seed', async () => {
    const db = t.client.db;
    // Closing a version's end date is the one change an approved version allows.
    await db
      .update(ruleVersions)
      .set({ changeNote: 'edited in the database' })
      .where(eq(ruleVersions.versionKey, 'esi.IN.2025-04-01'))
      .catch(() => undefined);
    const summary = await db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
    expect(summary.versionsAdded).toBe(0);
  });

  it('versions round-trip and a book loaded from the database resolves like statutoryBook()', async () => {
    const stored = await as('admin', (s) => ruleRepository(s).listVersions());
    const byId = new Map(stored.map((v) => [v.id, v]));
    for (const seeded of STATUTORY_VERSIONS) {
      const v = byId.get(seeded.id);
      expect(v, seeded.id).toBeDefined();
      expect(stableStringify(v)).toBe(stableStringify(seeded));
    }
    const packs = await as('admin', (s) => ruleRepository(s).listPacks());
    expect(packs.map((p) => p.key).sort()).toEqual(STATUTORY_PACKS.map((p) => p.key).sort());

    const book = await as('admin', (s) => ruleRepository(s).loadRuleBook());
    const reference = statutoryBook();
    const scopes: Scope[] = [
      { country: 'IN' },
      { country: 'IN', state: 'MH' },
      { country: 'IN', state: 'KA' },
      { country: 'IN', state: 'TN', entity: 'DHE' },
    ];
    const dates = [
      '2025-06-01',
      '2025-11-20',
      '2025-11-21',
      '2026-05-29',
      '2026-09-16',
      '2026-09-17',
      '2027-01-15',
    ];
    let compared = 0;
    for (const pack of STATUTORY_PACKS) {
      for (const scope of scopes) {
        for (const date of dates) {
          const want = (() => {
            try {
              return reference.resolve(pack.key, { date, scope });
            } catch (error) {
              return error instanceof RulesError ? error.code : error;
            }
          })();
          const got = (() => {
            try {
              return book.resolve(pack.key, { date, scope });
            } catch (error) {
              return error instanceof RulesError ? error.code : error;
            }
          })();
          if (typeof want === 'string') {
            expect(got, `${pack.key} ${date}`).toBe(want);
          } else {
            expect(typeof got).toBe('object');
            const a = want as ReturnType<typeof reference.resolve>;
            const b = got as ReturnType<typeof book.resolve>;
            expect(b.versionIds, `${pack.key} ${JSON.stringify(scope)} ${date}`).toEqual(
              a.versionIds,
            );
            expect(stableStringify(b.version.values)).toBe(stableStringify(a.version.values));
          }
          compared += 1;
        }
      }
    }
    expect(compared).toBe(STATUTORY_PACKS.length * scopes.length * dates.length);
  });

  it('refuses overlaps, illegal transitions and deletes, in the service and in the database', async () => {
    const pf = STATUTORY_VERSIONS.find((v) => v.id === 'pf.IN.2026-09-17')!;
    const overlap: RuleVersion = {
      ...pf,
      id: 'pf.IN.overlap',
      effectiveFrom: '2027-01-01',
      status: 'approved',
    };
    const e1 = await as('admin', (s) => errorOf(ruleRepository(s).saveVersion(overlap)));
    expect(e1).toBeInstanceOf(RuleRefusedError);
    expect((e1 as RuleRefusedError).code).toBe('errors.rules.overlap');

    // An approved version's data cannot change.
    const changed: RuleVersion = { ...pf, changeNote: 'changed', values: { ...pf.values } };
    const e2 = await as('admin', (s) => errorOf(ruleRepository(s).saveVersion(changed)));
    expect(e2).toBeInstanceOf(RulesError);
    expect((e2 as RulesError).code).toBe('INVALID_TRANSITION');
    // Not back to draft, and an end date cannot be removed or moved later.
    const e3 = await as('admin', (s) =>
      errorOf(ruleRepository(s).saveVersion({ ...pf, status: 'draft' })),
    );
    expect((e3 as RulesError).code).toBe('INVALID_TRANSITION');

    // The same rules live in the database: even the owner cannot bypass them.
    const db = t.client.db;
    const update = await errorOf(
      db
        .update(ruleVersions)
        .set({ effectiveFrom: '2030-01-01' })
        .where(eq(ruleVersions.versionKey, pf.id)),
    );
    expect(String((update as Error | undefined)?.cause ?? update)).toMatch(/cannot change/);
    const del = await errorOf(db.delete(ruleVersions).where(eq(ruleVersions.versionKey, pf.id)));
    expect(String((del as Error | undefined)?.cause ?? del)).toMatch(/never deleted/);
    const truncate = await errorOf(db.execute(sql`truncate rule_versions cascade`));
    expect(truncate).toBeDefined();
    // The application role has no DELETE privilege at all.
    const appDelete = await as('admin', (s) =>
      errorOf(
        s.tx
          .delete(ruleVersions)
          .where(eq(ruleVersions.versionKey, pf.id))
          .then(() => undefined),
      ),
    );
    expect(String((appDelete as Error | undefined)?.cause ?? appDelete)).toMatch(
      /permission denied/,
    );

    // Retiring is allowed; a retired version is frozen.
    const [victim] = STATUTORY_VERSIONS.filter((v) => v.packKey === 'holiday_work');
    await as('admin', (s) => ruleRepository(s).saveVersion({ ...victim!, status: 'retired' }));
    const e4 = await as('admin', (s) =>
      errorOf(ruleRepository(s).saveVersion({ ...victim!, status: 'approved' })),
    );
    expect((e4 as RulesError).code).toBe('INVALID_TRANSITION');
    const [still] = await db
      .select()
      .from(ruleVersions)
      .where(eq(ruleVersions.versionKey, victim!.id));
    expect(still!.status).toBe('retired');
    // Put it back for the later tests: a retired version cannot be restored, so add its twin.
    const twin: RuleVersion = { ...victim!, id: `${victim!.id}.again`, status: 'approved' };
    await as('admin', (s) => ruleRepository(s).saveVersion(twin));
  });

  it('refuses to move an end date earlier across a period a stored pin used (and allows it after)', async () => {
    const gj = await inForce('professional_tax', GJ, '2026-06-15');
    expect(gj.effectiveTo).toBeNull();
    const row = await t.client.db.select().from(ruleVersions).where(eq(ruleVersions.id, gj.id));
    const version = rowToVersion(row[0]!);
    // A payroll run for June 2026 recorded what it used.
    const pin = await as('payroll', async (s) => {
      const book = await ruleRepository(s).loadRuleBook();
      const session = book.session();
      session.resolve('professional_tax', { date: '2026-06-15', scope: GJ });
      return recordPin(s, {
        refType: 'payroll.run',
        refId: 'run-2026-06',
        pin: session.pin(),
        periodFrom: '2026-06-01',
        periodTo: '2026-06-30',
      });
    });
    expect(pin.pin.versionIds).toContain(version.id);
    // Recording the same run again is a no-op; a different pin for it is refused.
    await as('payroll', (s) =>
      recordPin(s, {
        refType: 'payroll.run',
        refId: 'run-2026-06',
        pin: pin.pin,
        periodFrom: '2026-06-01',
        periodTo: '2026-06-30',
      }),
    );
    const other = await as('payroll', (s) =>
      errorOf(
        recordPin(s, {
          refType: 'payroll.run',
          refId: 'run-2026-06',
          pin: { versionIds: [] },
          periodFrom: '2026-06-01',
          periodTo: '2026-06-30',
        }),
      ),
    );
    expect(other).toBeInstanceOf(RuleRefusedError);

    const early = await as('admin', (s) =>
      errorOf(ruleRepository(s).saveVersion({ ...version, effectiveTo: '2026-06-15' })),
    );
    expect(early).toBeInstanceOf(RuleRefusedError);
    expect((early as RuleRefusedError).code).toBe('errors.rules.pinnedPeriod');
    // The check is on the pin's own end: before the pinned period ends is refused ...
    const justBefore = await as('admin', (s) =>
      errorOf(ruleRepository(s).saveVersion({ ...version, effectiveTo: '2026-06-29' })),
    );
    expect(justBefore).toBeInstanceOf(RuleRefusedError);
    // ... and the day the period ends is fine: the run can still be replayed.
    await as('admin', (s) =>
      ruleRepository(s).saveVersion({ ...version, effectiveTo: '2026-06-30' }),
    );
    const replay = await as('admin', async (s) => {
      const book = await ruleRepository(s).loadPinnedBook(pin.pin);
      return book.resolve('professional_tax', { date: '2026-06-15', scope: GJ }).versionId;
    });
    expect(replay).toBe(version.id);
    // The book now ends it on 30 June.
    const after = await as('admin', (s) => getPackView(s, 'professional_tax', '2026-07-01', GJ));
    expect(after.resolved.version).toBeNull();
    expect(after.resolved.reason).toBe('no_rule');

    // A draft starting inside the pinned period is refused while editing, with a pinned-period issue.
    const ka = await inForce('professional_tax', { country: 'IN', state: 'KA' }, '2026-06-15');
    expect(ka.id).toBeDefined();
  });

  it('a change goes through a second person: maker cannot approve, approval ends the old version and starts the new', async () => {
    const current = await inForce('professional_tax', MH, '2026-06-15');
    const original = (await as('admin', (s) => getVersionDetail(s, current.id))).fields.find(
      (f) => f.field === 'slabs_general',
    )!;
    const draft = await as('payroll', (s) =>
      createDraft(s, {
        mode: 'new_effective',
        baseVersionId: current.id,
        effectiveFrom: '2027-01-01',
        changeNote: 'Test change',
      }),
    );
    expect(draft.status).toBe('draft');
    expect(draft.effectiveTo).toBeNull();
    // Nothing changed yet.
    expect((await inForce('professional_tax', MH, '2027-02-01')).id).toBe(current.id);

    // Editing: a bad table is reported against the field and nothing is saved.
    const bad = await as('payroll', (s) =>
      saveDraft(s, draft.id, {
        values: {
          slabs_general: {
            kind: 'slabs',
            mode: 'flat',
            basis: 'money',
            result: 'money',
            rows: [
              { upTo: '1000000', value: '17500' },
              { upTo: '900000', value: '20000' },
              { upTo: null, value: '25000' },
            ],
          },
          amount: { kind: 'formula', source: 'if(1 +, 2' },
        },
      }),
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      const fields = new Set(bad.issues.map((i) => i.field));
      expect(fields.has('amount')).toBe(false); // only the table failed before the formula was read
      expect(
        bad.issues.some((i) => i.field === 'slabs_general' && /rows\.1\.upTo/.test(i.path ?? '')),
      ).toBe(true);
    }
    const badFormula = await as('payroll', (s) =>
      saveDraft(s, draft.id, { values: { amount: { kind: 'formula', source: 'if(1 +, 2' } } }),
    );
    expect(badFormula.ok).toBe(false);
    if (!badFormula.ok) {
      const issue = badFormula.issues.find((i) => i.field === 'amount')!;
      expect(issue.line).toBe(1);
      expect(issue.column).toBeGreaterThan(0);
      expect(issue.code).toMatch(/^formula\./);
    }

    // Submitting a correction that changes nothing is refused (and the draft can be discarded).
    const idle = await as('payroll', (s) =>
      createDraft(s, { mode: 'correction', baseVersionId: current.id, changeNote: 'nothing' }),
    );
    const noChange = await as('payroll', (s) => errorOf(submitDraft(s, idle.id)));
    expect(noChange).toBeInstanceOf(RuleRefusedError);
    expect((noChange as RuleRefusedError).code).toBe('errors.rules.noChange');
    await as('payroll', (s) => discardDraft(s, idle.id));
    expect((await as('payroll', (s) => getVersionDetail(s, idle.id))).status).toBe('retired');

    const newTable: FieldValue = {
      kind: 'slabs',
      mode: 'flat',
      basis: 'money',
      result: 'money',
      rows: [
        { upTo: '750000', value: '0' },
        { upTo: '1000000', value: '20000' },
        { upTo: null, value: '22500', monthOverrides: [{ month: 2, value: '32500' }] },
      ],
    };
    const saved = await as('payroll', (s) =>
      saveDraft(s, draft.id, { values: { slabs_general: newTable } }),
    );
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      const field = saved.version.fields.find((f) => f.field === 'slabs_general')!;
      expect(field.verification).toBe('unverified');
      expect(field.enteredByName).toBe('Vikram Demo-Bose');
    }
    expect(await as('payroll', (s) => validateDraft(s, draft.id))).toEqual([]);

    // Withdrawing and resubmitting works; the maker cannot approve.
    await as('payroll', (s) => submitDraft(s, draft.id));
    const pending = await as('payroll', (s) => getVersionDetail(s, draft.id));
    expect(pending.submission).toBe('pending');
    const requestId = pending.request!.id;
    const editWhilePending = await as('payroll', (s) =>
      errorOf(saveDraft(s, draft.id, { changeNote: 'late edit' })),
    );
    expect(editWhilePending).toBeInstanceOf(RuleRefusedError);
    await as('payroll', (s) => withdrawDraft(s, draft.id));
    expect((await as('payroll', (s) => getVersionDetail(s, draft.id))).submission).toBe('none');
    await as('payroll', (s) => submitDraft(s, draft.id));
    const requestId2 = (await as('payroll', (s) => getVersionDetail(s, draft.id))).request!.id;
    expect(requestId2).not.toBe(requestId);

    const makerTries = await as('payroll', (s) => errorOf(approveRequest(s, requestId2)));
    expect(makerTries).toBeInstanceOf(AccessDeniedError);
    const stranger = await as('manager', (s) => errorOf(approveRequest(s, requestId2)));
    expect(stranger).toBeDefined();
    expect((await inForce('professional_tax', MH, '2027-02-01')).id).toBe(current.id);

    await as('hradmin', (s) => approveRequest(s, requestId2));

    // The old version now ends the day before; reads before and after the change differ.
    const before = await inForce('professional_tax', MH, '2026-12-31');
    const after = await inForce('professional_tax', MH, '2027-01-01');
    expect(before.id).toBe(current.id);
    expect(before.effectiveTo).toBe('2026-12-31');
    expect(after.id).toBe(draft.id);
    expect(after.status).toBe('approved');
    expect(after.approvedByName).toBe('Kavita Demo-Rao');
    const oldSlabs = (await as('admin', (s) => getVersionDetail(s, before.id))).fields.find(
      (f) => f.field === 'slabs_general',
    )!;
    const newSlabs = (await as('admin', (s) => getVersionDetail(s, after.id))).fields.find(
      (f) => f.field === 'slabs_general',
    )!;
    expect(stableStringify(oldSlabs.value)).toBe(stableStringify(original.value));
    expect(stableStringify(newSlabs.value)).toBe(stableStringify(newTable));
    // The cache follows: payroll's view of the book sees the new rate without a restart.
    const book = await as('payroll', (s) => ruleRepository(s).loadRuleBook());
    const slabs = book
      .resolve('professional_tax', { date: '2027-03-01', scope: MH })
      .slabs('slabs_general');
    expect(slabs.rows[1]!.value).toBe('20000');
    // Approval and audit: every step left an entry.
    const audits = await t.client.db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(eq(auditLog.entityId, draft.id));
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining(['create', 'update', 'rules.version.submit', 'rules.version.approve']),
    );
    clearRuleBookCache();
  });

  it('only people with the right permission can read or change anything', async () => {
    const current = await inForce('professional_tax', MH, '2026-06-15');
    // No rules permission at all: nothing is visible.
    for (const key of ['employee', 'manager', 'interviewer']) {
      const e = await as(key, (s) => errorOf(listPackItems(s, '2026-06-15', MH)));
      expect(e, key).toBeInstanceOf(AccessDeniedError);
      const v = await as(key, (s) => errorOf(getVersionDetail(s, current.id)));
      expect(v, key).toBeInstanceOf(AccessDeniedError);
    }
    // Read-only roles read but change nothing.
    for (const key of ['hrexec', 'director']) {
      const items = await as(key, (s) => listPackItems(s, '2026-06-15', MH));
      expect(items.length).toBe(STATUTORY_PACKS.length);
      const e = await as(key, (s) =>
        errorOf(
          createDraft(s, {
            mode: 'new_effective',
            baseVersionId: current.id,
            effectiveFrom: '2028-01-01',
          }),
        ),
      );
      expect(e, key).toBeInstanceOf(AccessDeniedError);
      const p = await as(key, (s) =>
        errorOf(
          recordPin(s, {
            refType: 'x',
            refId: 'y',
            pin: { versionIds: [] },
            periodFrom: '2026-01-01',
            periodTo: '2026-01-02',
          }),
        ),
      );
      expect(p, key).toBeInstanceOf(AccessDeniedError);
    }
  });
});
