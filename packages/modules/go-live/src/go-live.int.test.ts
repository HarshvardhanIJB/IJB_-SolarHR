import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from '@solarhr/db/orm';
import {
  auditLog,
  leaveLedgerEntries,
  leaveTypes,
  goLiveBatches,
  payAssignments,
  people,
  users,
} from '@solarhr/db';
import {
  approveRequest,
  createLoginsFor,
  loadActor,
  sendBackRequest,
  withScope,
  type Actor,
} from '@solarhr/core';
import { accrualHeldForGoLive, runAccrualJob } from '@solarhr/module-leave';
import { dryRunImport, getImportSpec, runImport } from '@solarhr/core/excel';
import { REVIEWER_EMAIL, createCompStaff } from '@solarhr/module-compensation/testing';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  decideItems,
  getBatch as getOrgBatch,
  setMapping,
  submitBatch as submitOrgBatch,
  uploadHierarchy,
  type ImportMapping,
} from '@solarhr/module-org';
import {
  checklist,
  decideException,
  declareNoOpeningBalances,
  discardBatch,
  getBatch,
  listBatches,
  reconciliation,
  reviewRows,
  submitBatch,
  sweepAbandonedBatches,
  uploadBatch,
} from './index';
import { seedGoLive } from './seed';
import {
  buildInventedHierarchy,
  filledTemplate,
  inventedSeats,
  inventedStats,
  INVENTED_DEPARTMENTS,
  REVISION_DATE,
  START_DATE,
  OPENING_DATE,
  seedGoLiveForTest,
} from './testing';

/*
 * The whole checklist with an invented company of about 50 seats and 40 people in two legal
 * entities, generated in code: every import goes through a dry run, an approval by a second person and
 * the totals to compare with the file. Nobody in it is real.
 */

const gate = await databaseTestGate();
const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error as { code?: string; message?: string },
  );

describe.skipIf(!gate.available)('data migration checklist (database)', () => {
  let t: SeededTestDatabase;
  const seats = inventedSeats();
  const stats = inventedStats(seats);
  const filled = seats.filter((s) => s.name);
  const db = () => t.client.db;
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), await t.actor(key), work);
  const asActor = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const make = (key: string, specKey: string, rows: Record<string, string | number>[]) =>
    as(key, (s) => filledTemplate(s, specKey, rows));
  const uploadBytes = (key: string, specKey: string, bytes: Buffer, name = 'file.xlsx') =>
    as(key, (s) => uploadBatch(s, { specKey, fileName: name, bytes }));
  const upload = async (
    key: string,
    specKey: string,
    rows: Record<string, string | number>[],
    name = 'file.xlsx',
  ) => uploadBytes(key, specKey, await make(key, specKey, rows), name);
  const send = async (batchId: string) => as('hradmin', (s) => submitBatch(s, batchId));
  /** An existing Excel import page's own commit (the kit), as the checklist lists it. */
  const kitImport = async (specKey: string, rows: Record<string, string | number>[]) => {
    const hr = await t.actor('hradmin');
    const bytes = await as('hradmin', (s) => filledTemplate(s, specKey, rows));
    return runImport(db(), hr, getImportSpec(specKey), { fileName: `${specKey}.xlsx`, bytes });
  };
  const approve = (requestId: string) => as('admin', (s) => approveRequest(s, requestId));
  const approveAsPayroll = (requestId: string) =>
    as('payroll', (s) => approveRequest(s, requestId));
  const stateOf = async (key: string) => {
    const list = await as('hradmin', (s) => checklist(s));
    return list.find((x) => x.key === key)!;
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedGoLiveForTest(t);
    // The company's own pay is what the checklist brings in: none of the starter data's.
    await t.client.pool.query('delete from pay_assignments');
  }, 600_000);
  afterAll(() => t?.drop());

  it('generates a company of 50 seats and 40 people', () => {
    expect(stats.seats).toBe(50);
    expect(stats.filled).toBe(40);
    expect(stats.vacant).toBe(10);
    expect(seats.map((s) => s.email).filter(Boolean)).toHaveLength(40);
    expect(new Set(seats.map((s) => s.email).filter(Boolean)).size).toBe(40);
  });

  it('refuses a step before the one it follows, and an empty checklist starts at nothing', async () => {
    const list = await as('hradmin', (s) => checklist(s));
    expect(list.map((x) => x.key)).toEqual([
      'organisation',
      'people',
      'identifiers',
      'leave',
      'pay',
      'logins',
    ]);
    // Every import step starts from nothing; the sign-ins step reads where access administration stands
    // (HR may manage users, so it is shown), and is only hidden from someone who may not.
    expect(list.slice(0, 5).map((x) => x.state)).toEqual([
      'not_started',
      'not_started',
      'not_started',
      'not_started',
      'not_started',
    ]);
    expect(['not_started', 'in_progress', 'committed']).toContain(list[5]!.state);
    expect(list[5]).toMatchObject({ mode: 'access', href: '/staff/settings/access' });
    expect(list.slice(0, 5).map((x) => x.ready)).toEqual([true, false, false, false, false]);
    const payrollView = await as('payroll', (s) => checklist(s));
    expect(payrollView[5]!.state).toBe('not_available');
    const early = await errorOf(
      upload('hradmin', 'leave.opening', [
        {
          'Work email': 'x@invented.example.test',
          'Leave type code': 'EL',
          'Balance as of': START_DATE,
          Days: 1,
        },
      ]),
    );
    expect(early?.code).toBe('errors.goLive.previousStep');
  });

  it('1 organisation: the hierarchy import brings the seats and people in on a second approval', async () => {
    const bytes = await buildInventedHierarchy(seats);
    const uploaded = await as('hradmin', (s) =>
      uploadHierarchy(s, { fileName: 'hierarchy.xlsx', bytes }),
    );
    const id = uploaded.batchId;
    const state = await as('hradmin', (s) => getOrgBatch(s, id));
    const mapping: ImportMapping = {
      ...state.mapping,
      entities: { alpha: t.id('entity:DHE'), beta: t.id('entity:DHP') },
      effectiveFrom: START_DATE,
    };
    await as('hradmin', (s) => setMapping(s, id, mapping));
    const after = await as('hradmin', (s) => getOrgBatch(s, id));
    const keys = after.plan.items
      .filter((i) => i.requiresDecision && i.status === 'open')
      .map((i) => i.key);
    await as('hradmin', (s) => decideItems(s, id, keys, 'accepted'));
    const { approvalRequestId } = await as('hradmin', (s) => submitOrgBatch(s, id));
    expect((await stateOf('organisation')).state).toBe('awaiting_approval');
    // The organisation's route is HR review: with the starter data a second HR reviewer exists and decides.
    const [reviewer] = await db()
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, REVIEWER_EMAIL));
    const reviewerActor = await loadActor(db(), { orgId: t.orgId, userId: reviewer!.id });
    await asActor(reviewerActor, (s) => approveRequest(s, approvalRequestId));
    expect((await stateOf('organisation')).state).toBe('committed');
    const rows = await db()
      .select({ n: sql<number>`count(*)::int` })
      .from(people)
      .where(sql`work_email like '%@invented.example.test'`);
    expect(rows[0]!.n).toBe(40);
  }, 300_000);

  it('2 people: the existing import page, listed as it is: a dry run with errors saves nothing, a clean file commits', async () => {
    const hr = await t.actor('hradmin');
    const badFile = await as('hradmin', (x) =>
      filledTemplate(x, 'people.employees', [
        { 'Work email': 'nobody@invented.example.test', Gender: 'undisclosed' },
      ]),
    );
    const dry = await as('hradmin', (x) =>
      dryRunImport(x, getImportSpec('people.employees'), { fileName: 'bad.xlsx', bytes: badFile }),
    );
    expect(dry.ok).toBe(false);
    expect(dry.errors[0]!.message).toMatch(/No person with this work email/);
    expect(dry.annotated).not.toBeNull();
    expect((await stateOf('people')).state).toBe('not_started');

    const rows = filled.map((s, i) => ({
      'Work email': s.email!,
      'Date of birth': `19${70 + (i % 30)}-0${1 + (i % 9)}-1${i % 9}`,
      Gender: 'undisclosed',
    }));
    const outcome = await kitImport('people.employees', rows);
    expect(outcome.status).toBe('committed');
    const done = await stateOf('people');
    expect(done).toMatchObject({
      state: 'committed',
      mode: 'kit',
      href: '/staff/people/import/employees',
    });
    expect(done.uploadedBy).toBeTruthy();
    void hr;
  }, 300_000);

  it('3 identifiers: the existing import page, listed as it is; each value waits for its own approval', async () => {
    const rows = filled.map((s, i) => ({
      'Work email': s.email!,
      PAN: `ZZZP${String.fromCharCode(65 + (i % 26))}${String(2000 + i)}K`,
    }));
    const outcome = await kitImport('people.statutory', rows);
    expect(outcome.status, JSON.stringify(outcome)).toBe('committed');
    expect((await stateOf('identifiers')).state).toBe('committed');
    // No PAN is in an audit entry of the checklist.
    const audits = await db()
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityType, 'go_live.batch'));
    expect(
      JSON.stringify(audits, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    ).not.toMatch(/ZZZP[A-Z]\d{4}K/);
  }, 300_000);

  it('6 logins: read from access administration, and made there for the people who were brought in', async () => {
    const before = await stateOf('logins');
    expect(['not_started', 'in_progress']).toContain(before.state);
    const mine = await db()
      .select({ id: people.id })
      .from(people)
      .where(sql`work_email like '%@invented.example.test'`)
      .limit(3);
    const made = await as('hradmin', (s) =>
      createLoginsFor(
        s,
        mine.map((m) => m.id),
      ),
    );
    expect(made.map((m) => m.status)).toEqual(['created', 'created', 'created']);
    const after = await stateOf('logins');
    expect(after.rowCount).toBe(before.rowCount + 3);
    expect(['in_progress', 'committed']).toContain(after.state);
  }, 120_000);

  it('holds nightly accrual until the leave step is committed, so imported people are not credited first', async () => {
    expect(await as('hradmin', (s) => accrualHeldForGoLive(s))).toBe(true);
    const run = await runAccrualJob(db(), { now: new Date('2026-05-10T04:00:00Z') });
    expect(run.errors).toBe(0);
    expect(run.credited).toBe(0);
    const credited = await db()
      .select({ n: sql<number>`count(*)::int` })
      .from(leaveLedgerEntries)
      .where(eq(leaveLedgerEntries.sourceType, 'accrual'));
    expect(credited[0]!.n).toBe(0);
  }, 120_000);

  it('4 leave: opening balances per person and type, refused where they contradict the ledger', async () => {
    // The company's leave types (the starter data has none without the demo set).
    await db()
      .insert(leaveTypes)
      .values([
        { orgId: t.orgId, code: 'EL', name: 'Earned leave', category: 'earned' },
        { orgId: t.orgId, code: 'CL', name: 'Casual leave', category: 'casual' },
      ])
      .onConflictDoNothing();
    const codes = ['EL', 'CL'];
    expect(codes.length).toBe(2);
    const rows = filled.flatMap((s, i) =>
      codes.map((code, k) => ({
        'Work email': s.email!,
        'Leave type code': code,
        'Balance as of': OPENING_DATE,
        Days: 5 + ((i + k) % 7) + (k === 1 ? 0.5 : 0),
      })),
    );
    const batch = await upload('hradmin', 'leave.opening', rows, 'leave.xlsx');
    expect(batch.status, JSON.stringify(batch.errors.slice(0, 3))).toBe('dry_run_clean');
    expect(batch.rowCount).toBe(80);
    const { approvalRequestId } = await send(batch.batchId);
    await approve(approvalRequestId);
    expect((await stateOf('leave')).state).toBe('committed');
    // With the leave step committed the hold is lifted.
    expect(await as('hradmin', (s) => accrualHeldForGoLive(s))).toBe(false);
    const entries = await db()
      .select()
      .from(leaveLedgerEntries)
      .where(eq(leaveLedgerEntries.kind, 'opening'));
    expect(entries).toHaveLength(80);
    // A person and type cannot have a second opening, in another file either.
    const second = await upload('hradmin', 'leave.opening', [rows[0]!], 'leave-again.xlsx');
    expect(second.status).toBe('dry_run_errors');
    expect(second.errors[0]!.message).toMatch(/already has an opening balance/);
  }, 300_000);

  it('5 pay: history by date against the grade structure; one pay outside its band is an exception to accept', async () => {
    const rows = filled.flatMap((s) => [
      {
        'Work email': s.email!,
        'Effective from': START_DATE,
        'Annual pay (rupees)': s.annualRupees!,
        Reason: 'joining',
      },
      ...(s.revisedRupees
        ? [
            {
              'Work email': s.email!,
              'Effective from': REVISION_DATE,
              'Annual pay (rupees)': s.revisedRupees,
              Reason: 'revision',
            },
          ]
        : []),
    ]);
    // One person is paid above the top of the grade's band.
    const odd = rows.find((r) => r['Work email'] === filled[5]!.email && r.Reason === 'joining')!;
    odd['Annual pay (rupees)'] = bandTop(filled[5]!.grade) + 100_000;
    const batch = await upload('hradmin', 'compensation.pay_history', rows, 'pay.xlsx');
    expect(batch.status, JSON.stringify(batch.errors.slice(0, 3))).toBe('dry_run_clean');
    expect(batch.warnings.some((w) => w.code === 'compensation.pay.outsideBand')).toBe(true);
    // The uploader sends it; the pay outside its band is the approver's to decide, row by row.
    let { approvalRequestId } = await send(batch.batchId);
    const view = await as('hradmin', (s) => getBatch(s, batch.batchId));
    expect(view).toMatchObject({
      status: 'awaiting_approval',
      exceptionCount: 1,
      exceptions: [{ row: expect.any(Number), accepted: false }],
    });
    const outside = view.exceptions[0]!.row;
    // The uploader cannot decide on it, and an approver who may not see pay can neither open the rows nor decide.
    const reason = 'Checking the pay against the earlier records';
    expect(
      (
        await errorOf(
          as('hradmin', (s) => decideException(s, batch.batchId, outside, true, reason)),
        )
      )?.code,
    ).toBe('errors.core.accessDenied');
    const payroll = await t.actor('payroll');
    const blind = {
      ...payroll,
      grants: payroll.grants.filter((g) => g.permission !== 'sensitive.salary.reveal'),
    };
    expect(
      await errorOf(asActor(blind, (s) => reviewRows(s, batch.batchId, reason))),
    ).toBeDefined();
    expect(
      await errorOf(
        asActor(blind, (s) => decideException(s, batch.batchId, outside, true, reason)),
      ),
    ).toBeDefined();
    // The administrator holds no pay reveal by default: an approval by them is refused (the route is payroll's).
    expect(await errorOf(approve(approvalRequestId))).toBeDefined();
    // With the exception still open, the approval is refused and the batch stays waiting.
    expect((await errorOf(approveAsPayroll(approvalRequestId)))?.code).toBe(
      'errors.goLive.exceptionsOpen',
    );
    expect((await stateOf('pay')).state).toBe('awaiting_approval');
    // A decision of another person does not count: someone else holding the pay permission accepts the
    // exception, and the one who approves still finds it open.
    const other = await createCompStaff(t, {
      name: 'Esha Second Demo-Migrate',
      roleKey: 'payroll',
    });
    await asActor(await other.actor(), (s) =>
      decideException(s, batch.batchId, outside, true, reason),
    );
    expect((await errorOf(approveAsPayroll(approvalRequestId)))?.code).toBe(
      'errors.goLive.exceptionsOpen',
    );
    // Sent back, the file is clean again with no decision left from the round before, and goes again.
    await as('payroll', (s) =>
      sendBackRequest(s, approvalRequestId, { comment: 'Please send it again' }),
    );
    const sentBack = await as('hradmin', (s) => getBatch(s, batch.batchId));
    expect(sentBack.status).toBe('dry_run_clean');
    expect(sentBack.exceptions).toEqual([{ row: outside, accepted: false }]);
    approvalRequestId = (await send(batch.batchId)).approvalRequestId;
    expect((await as('hradmin', (s) => getBatch(s, batch.batchId))).exceptions).toEqual([
      { row: outside, accepted: false },
    ]);
    // Opening the pay needs a reason, and leaves an audit entry that says amounts were shown (and no amount).
    expect((await errorOf(as('payroll', (s) => reviewRows(s, batch.batchId, ''))))?.code).toBe(
      'errors.goLive.reasonNeeded',
    );
    expect(
      (await errorOf(as('payroll', (s) => decideException(s, batch.batchId, outside, true, ' '))))
        ?.code,
    ).toBe('errors.goLive.reasonNeeded');
    const review = await as('payroll', (s) => reviewRows(s, batch.batchId, reason));
    const revealed = await db()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'go_live.rows.reveal'));
    expect(revealed).toHaveLength(1);
    expect(revealed[0]!.metadata).toMatchObject({ amountsShown: true, reason });
    expect(JSON.stringify(revealed[0]!.metadata)).not.toContain(String(filled[0]!.annualRupees!));
    expect(review).toHaveLength(rows.length);
    expect(review.every((r) => r.person.length > 0)).toBe(true);
    expect(review.filter((r) => r.outsideBand).map((r) => r.row)).toEqual([outside]);
    await as('payroll', (s) => decideException(s, batch.batchId, outside, true, reason));
    expect((await as('hradmin', (s) => getBatch(s, batch.batchId))).exceptions).toEqual([
      { row: outside, accepted: true },
    ]);
    await approveAsPayroll(approvalRequestId);
    expect((await stateOf('pay')).state).toBe('committed');
    const rowsIn = await db()
      .select()
      .from(payAssignments)
      .where(eq(payAssignments.note, 'Imported from the earlier records'));
    expect(rowsIn.length).toBe(rows.length);
    expect(rowsIn.filter((r) => r.status === 'active')).toHaveLength(40);
    // The sealed amount is not readable in the row, and no amount is in any audit entry.
    expect(rowsIn.every((r) => r.annualPayEnc.startsWith('v1.'))).toBe(true);
    expect(JSON.stringify(rowsIn)).not.toContain(String(BigInt(filled[0]!.annualRupees!) * 100n));
  }, 300_000);

  it('blanks the sealed rows of a file that was never sent, after a set number of days, and keeps its totals', async () => {
    await db()
      .insert(leaveTypes)
      .values({ orgId: t.orgId, code: 'XL', name: 'Extra leave', category: 'casual' })
      .onConflictDoNothing();
    const abandoned = await upload(
      'hradmin',
      'leave.opening',
      [
        {
          'Work email': filled[0]!.email!,
          'Leave type code': 'XL',
          'Balance as of': OPENING_DATE,
          Days: 3,
        },
      ],
      'abandoned.xlsx',
    );
    expect(abandoned.status).toBe('dry_run_clean');
    const rowOf = () =>
      db()
        .select()
        .from(goLiveBatches)
        .where(eq(goLiveBatches.id, abandoned.batchId))
        .then((r) => r[0]!);
    expect((await rowOf()).payloadEnc).not.toBeNull();
    // Not yet old enough: nothing is swept.
    expect(await sweepAbandonedBatches(db(), { now: new Date() })).toBe(0);
    expect((await rowOf()).payloadEnc).not.toBeNull();
    const swept = await sweepAbandonedBatches(db(), {
      now: new Date(Date.now() + 20 * 86_400_000),
    });
    expect(swept).toBeGreaterThanOrEqual(1);
    const after = await rowOf();
    expect(after.payloadEnc).toBeNull();
    expect(after.payloadPurgedAt).not.toBeNull();
    expect(after.status).toBe('rejected');
    expect(after.sourceTotals).toMatchObject({ rows: 1 });
  }, 300_000);

  it('says what a step still needs and the screen that makes it', async () => {
    const bare = await createSeededTestDatabase();
    try {
      await seedGoLive(bare.client.db, bare.orgId);
      const hr = await bare.actor('hradmin');
      const list = await withScope(bare.client.db, hr, (s) => checklist(s));
      const missing = (key: string) => list.find((x) => x.key === key)!.missing;
      // Only this module is seeded here, so HR holds none of the permissions the target screens ask
      // for: what is missing is said, and no link is offered to a screen they could not open.
      expect(missing('leave')).toEqual([{ key: 'leaveTypes', href: null }]);
      expect(missing('pay')).toEqual([
        { key: 'structures', href: null },
        { key: 'payGroups', href: null },
      ]);
      // With the permission of each screen's own read, the link is offered.
      const grant = (permission: string) => ({
        ...hr.grants[0]!,
        permission,
        scopeType: 'all' as const,
        scopeRef: null,
      });
      const widened = {
        ...hr,
        grants: [
          ...hr.grants,
          grant('leave.type.read'),
          grant('compensation.structure.read'),
          grant('payroll.group.read'),
        ],
      };
      const linked = await withScope(bare.client.db, widened, (s) => checklist(s));
      const linkedMissing = (key: string) => linked.find((x) => x.key === key)!.missing;
      expect(linkedMissing('leave')).toEqual([{ key: 'leaveTypes', href: '/staff/leave/types' }]);
      expect(linkedMissing('pay')).toEqual([
        { key: 'structures', href: '/staff/compensation/structures' },
        { key: 'payGroups', href: '/staff/payroll/groups' },
      ]);
      expect(missing('people')).toEqual([]);
      // The step is shown but cannot take a file until it exists.
      const err = await errorOf(
        withScope(bare.client.db, hr, (s) =>
          uploadBatch(s, {
            specKey: 'leave.opening',
            fileName: 'x.xlsx',
            bytes: new Uint8Array(4),
          }),
        ),
      );
      expect(err).toBeDefined();
    } finally {
      await bare.drop();
    }
  }, 120_000);

  it('totals match the files: headcount by department, leave days by type, monthly gross', async () => {
    const r = await as('hradmin', (s) => reconciliation(s));
    for (const dept of INVENTED_DEPARTMENTS) {
      const flat = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
      const row = r.headcountByDepartment.find((d) => flat(d.department) === flat(dept));
      expect(row, `${dept} in ${JSON.stringify(r.headcountByDepartment)}`).toBeDefined();
      expect(row!.count, dept).toBe(stats.byDept.get(dept));
      expect(row!.inFile, dept).toBe(stats.byDept.get(dept));
    }
    expect(r.withoutManager).toBeGreaterThanOrEqual(0);
    expect(r.leave.length).toBe(2);
    expect(r.leave.every((x) => x.matches === true)).toBe(true);
    expect(r.pay).not.toBeNull();
    expect(r.pay!.matches).toBe(true);
    // The pay total is the file's: the revised pay where there is one, a twelfth of a year.
    const odd = bandTop(filled[5]!.grade) + 100_000;
    const expected =
      stats.monthlyGrossPaise -
      (BigInt(filled[5]!.revisedRupees ?? filled[5]!.annualRupees!) * 100n) / 12n +
      (BigInt(filled[5]!.revisedRupees ?? odd) * 100n) / 12n;
    expect(BigInt(r.pay!.monthlyGrossPaise)).toBe(expected);
  });

  it('shows no pay total to someone without the pay reveal permission', async () => {
    const hr = await t.actor('hradmin');
    const withoutPay = {
      ...hr,
      grants: hr.grants.filter((g) => g.permission !== 'sensitive.salary.reveal'),
    };
    const r = await asActor(withoutPay, (s) => reconciliation(s));
    expect(r.pay).toBeNull();
    expect(r.leave.length).toBe(2);
  });

  it('keeps the audit trail without a PAN or an amount, and shows who did each step', async () => {
    const batches = await as('hradmin', (s) => listBatches(s));
    expect(batches.filter((b) => b.status === 'committed')).toHaveLength(2);
    expect(batches.every((b) => b.uploadedBy !== null)).toBe(true);
    const text = JSON.stringify(
      await db()
        .select()
        .from(auditLog)
        .where(sql`action like 'go_live.%' or action like 'compensation.pay.import'`),
      (_key, value) => (typeof value === 'bigint' ? value.toString() : value),
    );
    expect(text).not.toMatch(/ZZZP[A-Z]\d{4}K/);
    expect(text).not.toContain(String(BigInt(filled[0]!.annualRupees!) * 100n));
  });

  it("does not sweep a file that was sent back from approval: its sealed rows are still the uploader's", async () => {
    const rowsFor = [
      {
        'Work email': filled[1]!.email!,
        'Leave type code': 'XL',
        'Balance as of': OPENING_DATE,
        Days: 2,
      },
    ];
    // XL has an opening already for filled[0] only; a different person has none.
    const batch = await upload('hradmin', 'leave.opening', rowsFor, 'sent-back.xlsx');
    expect(batch.status, JSON.stringify(batch.errors)).toBe('dry_run_clean');
    const { approvalRequestId } = await send(batch.batchId);
    await as('admin', (s) => sendBackRequest(s, approvalRequestId, { comment: 'Send it again' }));
    expect((await as('hradmin', (s) => getBatch(s, batch.batchId))).status).toBe('dry_run_clean');
    await sweepAbandonedBatches(db(), { now: new Date(Date.now() + 40 * 86_400_000) });
    const [row] = await db()
      .select()
      .from(goLiveBatches)
      .where(eq(goLiveBatches.id, batch.batchId));
    expect(row!.payloadEnc).not.toBeNull();
    expect(row!.status).toBe('dry_run_clean');
    await as('hradmin', (s) => discardBatch(s, batch.batchId));
  }, 120_000);

  it('"no opening balances" is its own file, held and approved like any other', async () => {
    const declared = await as('hradmin', (s) => declareNoOpeningBalances(s));
    expect(declared).toMatchObject({
      status: 'dry_run_clean',
      rowCount: 0,
      alreadyUploaded: false,
    });
    const again = await as('hradmin', (s) => declareNoOpeningBalances(s));
    expect(again).toMatchObject({ batchId: declared.batchId, alreadyUploaded: true });
    const { approvalRequestId } = await send(declared.batchId);
    // Not by the one who declared it.
    expect(await errorOf(as('hradmin', (s) => approveRequest(s, approvalRequestId)))).toBeDefined();
    await approve(approvalRequestId);
    expect((await as('hradmin', (s) => getBatch(s, declared.batchId))).status).toBe('committed');
  }, 120_000);

  it('is for people with the migration permission: every service refuses the others', async () => {
    const employee = await t.actor('employee');
    const manager = await t.actor('manager');
    const hrexec = await t.actor('hrexec');
    const id = '00000000-0000-4000-8000-000000000001';
    for (const actor of [employee, manager, hrexec]) {
      const calls: (() => Promise<unknown>)[] = [
        () => asActor(actor, (s) => checklist(s)),
        () => asActor(actor, (s) => reconciliation(s)),
        () => asActor(actor, (s) => listBatches(s)),
        () => asActor(actor, (s) => getBatch(s, id)),
        () =>
          asActor(actor, (s) =>
            uploadBatch(s, {
              specKey: 'leave.opening',
              fileName: 'x.xlsx',
              bytes: new Uint8Array(4),
            }),
          ),
        () => asActor(actor, (s) => submitBatch(s, id)),
        () => asActor(actor, (s) => discardBatch(s, id)),
        () => asActor(actor, (s) => reviewRows(s, id, 'checking the file')),
        () => asActor(actor, (s) => decideException(s, id, 2, true, 'checking the file')),
      ];
      for (const call of calls) expect(await errorOf(call())).toBeDefined();
    }
    // Migration permission alone is not enough: the spec's own import permission is needed too.
    const hr = await t.actor('hradmin');
    const noLeave = {
      ...hr,
      grants: hr.grants.filter(
        (g) => g.permission !== 'leave.opening.import' && !g.permission.startsWith('leave.*'),
      ),
    };
    expect(
      await errorOf(
        asActor(noLeave, (s) =>
          uploadBatch(s, {
            specKey: 'leave.opening',
            fileName: 'x.xlsx',
            bytes: new Uint8Array(4),
          }),
        ),
      ),
    ).toBeDefined();
  });
});

function bandTop(grade: string): number {
  const m = /^L(\d+)$/.exec(grade);
  return (100_000 + (m ? 10 - Number(m[1]) : 11) * 50_000) * 4;
}
