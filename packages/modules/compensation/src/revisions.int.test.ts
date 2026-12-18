import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from '@solarhr/db/orm';
import { auditLog, documents, payAssignments, payRevisions } from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  maskSensitive,
  NotFoundError,
  rejectRequest,
  withScope,
  type Actor,
} from '@solarhr/core';
import { createSeededTestDatabase, databaseTestGate } from '@solarhr/core/testing';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { simplePdf } from '@solarhr/module-joining';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { registerOrgModule } from '@solarhr/module-org';
import { registerPeopleModule } from '@solarhr/module-people';
import {
  approveRun,
  createRun,
  getPersonSheet,
  getVariance,
  listRunPeople,
  lockRun,
  markReviewed,
  queueCompute,
  runComputeSweep,
  runPeopleLocked,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  addEmployeeLogin,
  addTeamKyc,
  closeAttendancePeriod,
  createCompStaff,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  listRevisions,
  myRevisionLetters,
  proposeRevision,
  revisionLetterLink,
  runRevisionLetters,
  setCompensationClockOverride,
  signRevisionLetter,
  type RevisionInput,
} from './index';

registerOrgModule();
registerPeopleModule();

/*
 * Pay revisions (WP-38, CMP-08) on a team of invented people under a prefix of its own, told as one
 * story with the clocks pinned to 28 September 2026 (tax year 2026-27, which began on 1 April 2026):
 * the proposal rules, the separate approver, the band and its exception, the closed tax year, the
 * correction by a later revision, the letter made from the template and signed by the person, and
 * (the golden case) arrears that reach the person by themselves in the next payroll run.
 *
 * GOLDEN CASE, worked by hand. Asha's annual pay goes from ₹7,20,000 to ₹8,40,000 effective 1 August
 * 2026. August was paid in full (no loss of pay, 31 of 31 days, so nothing is prorated). The demo
 * structure (seed.ts) is, per month:
 *   basic   = round_rupee(annual × 50% / 12)       30,000 → 35,000   (+5,000)
 *   hra     = round_rupee(basic × 40%)             12,000 → 14,000   (+2,000)
 *   conveyance, mobile = the grade allowance (not prorated, does not depend on pay)      (+0)
 *   special = round_rupee(annual / 12) − basic − hra − conveyance − mobile
 *             = 60,000 → 70,000 less the rises above                                    (+3,000)
 * so the September run shows, for August, three arrears earning lines of ₹5,000 + ₹2,000 + ₹3,000 =
 * ₹10,000 (1,000,000 paise), and Asha's September gross is a full month at the new pay (₹70,000) plus
 * those ₹10,000 = ₹80,000. Her PF wage is above the ceiling both ways and her professional tax slab
 * does not move, so no statutory arrears are expected: any that appear must not be negative.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const at = (date: string, hhmm = '10:00') => new Date(zonedMs(date, hhmm, TZ));
const clock = at('2026-09-28');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
  setCompensationClockOverride(fn);
};

const T = (n: bigint | string) => BigInt(n);

describe.skipIf(!gate.available)('pay revisions (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  let ashaLogin: Actor;
  let devLogin: Actor;
  let manager: Actor;
  let otherEntityHr: Actor;
  let augRunId: string;
  let sepRunId: string;
  let ashaRevisionId: string;
  let ashaAssignmentId: string;
  let ashaApprovalId: string;
  let balaFirst: { id: string; assignmentId: string } | null = null;

  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const revise = (employment: string, revision: RevisionInput, by: Actor = team.hr) =>
    as(by, (s) => proposeRevision(s, employment, revision));
  const approve = (requestId: string) => as(team.reviewer, (s) => approveRequest(s, requestId));
  const revisionRow = async (id: string) =>
    (await db().select().from(payRevisions).where(eq(payRevisions.id, id)))[0]!;
  const assignmentRow = async (id: string) =>
    (await db().select().from(payAssignments).where(eq(payAssignments.id, id)))[0]!;
  /** The text of a refusal that came from a database guard (the driver wraps it, the cause names the guard). */
  const refusedByDatabase = async (promise: PromiseLike<unknown>): Promise<string> => {
    try {
      await promise;
      return 'NOT REFUSED';
    } catch (error) {
      const e = error as { message: string; cause?: { message?: string } };
      return `${e.message} ${e.cause?.message ?? ''}`;
    }
  };
  const compute = async (runId: string) => {
    await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
    const swept = await runComputeSweep(db(), { now: clock });
    expect(swept.failed).toBe(0);
  };
  const lockThrough = async (runId: string, reviewFlagged: boolean) => {
    await as(preparer, (s) => sendForVerification(s, { runId }));
    if (reviewFlagged) {
      const variance = await as(verifier, (s) => getVariance(s, { runId }));
      const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
      if (flagged.length > 0)
        await as(verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
    }
    await as(verifier, (s) => verifyRun(s, { runId }));
    await as(team.reviewer, (s) => approveRun(s, { runId }));
    return as(preparer, (s) => lockRun(s, { runId }));
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    storage = await createTestObjectStore();
    await seedPayrollRunForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'WRV', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'WRV', noBank: [] });
    preparer = await (
      await createCompStaff(t, { name: 'Prema Demo-Revise', roleKey: 'payroll' })
    ).actor();
    verifier = await (
      await createCompStaff(t, { name: 'Vikram Demo-Revise', roleKey: 'payroll' })
    ).actor();
    // An HR executive of another company: the team's people are not in their scope.
    otherEntityHr = await (
      await createCompStaff(t, {
        name: 'Oma Demo-Revise',
        roleKey: 'hr_executive',
        scope: { entity: 'DHE' },
      })
    ).actor();
    manager = team.managers.lead;
    // Asha can sign into her own letter; Dev is an HR executive (so is able to propose) who must not revise own pay.
    ashaLogin = await addEmployeeLogin(t, {
      name: team.fx.names.asha,
      personId: team.fx.persons.asha,
      roleKey: 'employee',
    });
    devLogin = await addEmployeeLogin(t, {
      name: team.fx.names.dev,
      personId: team.fx.persons.dev,
      roleKey: 'hr_executive',
    });

    // August is paid in full and locked, at the pay the team started with.
    await closeAttendancePeriod(t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      holidays: ['2026-08-15'],
      now: clock,
    });
    const aug = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-08' }),
    );
    augRunId = aug.id;
    await compute(augRunId);
    const locked = await lockThrough(augRunId, false);
    expect(locked.status).toBe('locked');
    // September's attendance closes too, so the next run can be computed.
    await closeAttendancePeriod(t, team, { from: '2026-08-26', to: '2026-09-25', now: clock });
  }, 900_000);

  afterAll(async () => {
    pin(false);
    await storage?.cleanup();
    await t?.drop();
  });

  // ------------------------------------------------------------------------------ the rules

  it('needs the permission to propose: a manager and a payroll clerk are refused', async () => {
    const input: RevisionInput = {
      annualPay: '84000000',
      effectiveFrom: '2026-08-01',
      reason: 'revision',
    };
    await expect(revise(team.employments.asha, input, manager)).rejects.toBeInstanceOf(
      AccessDeniedError,
    );
    await expect(revise(team.employments.asha, input, preparer)).rejects.toBeInstanceOf(
      AccessDeniedError,
    );
    // Reading revisions is a permission of its own, which a manager does not hold either.
    await expect(as(manager, (s) => listRevisions(s))).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it('refuses an effective date before the tax year began (the year is closed)', async () => {
    await expect(
      revise(team.employments.asha, {
        annualPay: '84000000',
        effectiveFrom: '2026-03-31',
        reason: 'revision',
      }),
    ).rejects.toMatchObject({ code: 'errors.revisions.closedYear' });
  });

  it('does not let a person revise their own pay', async () => {
    await expect(
      revise(
        team.employments.dev,
        { annualPay: '66000000', effectiveFrom: '2026-10-01', reason: 'revision' },
        devLogin,
      ),
    ).rejects.toMatchObject({ code: 'errors.revisions.own' });
  });

  it('refuses a rise above the grade band without a stated exception, and keeps it flagged with one', async () => {
    // Dev's grade (L7) tops out at ₹10,00,000 in the demo policy.
    const input: RevisionInput = {
      annualPay: '120000000',
      effectiveFrom: '2026-10-01',
      reason: 'promotion',
    };
    await expect(revise(team.employments.dev, input)).rejects.toMatchObject({
      code: 'errors.revisions.needsException',
    });
    const made = await revise(team.employments.dev, {
      ...input,
      exceptionNote: 'Critical skill; the offer was matched.',
    });
    expect(made.bandState).toBe('above');
    const row = await revisionRow(made.id);
    expect(row).toMatchObject({
      bandState: 'above',
      exceptionNote: 'Critical skill; the offer was matched.',
      letterStatus: 'waiting_approval',
    });
    // A rejected revision never takes effect and never gets a letter.
    await as(team.reviewer, (s) => rejectRequest(s, made.approvalRequestId, { comment: 'No.' }));
    expect(await revisionRow(made.id)).toMatchObject({ letterStatus: 'none' });
    expect((await assignmentRow(made.assignmentId)).status).toBe('rejected');
  });

  it('records a within-band revision as within, pending, with no letter yet', async () => {
    const made = await revise(team.employments.asha, {
      annualPay: '84000000',
      effectiveFrom: '2026-08-01',
      reason: 'revision',
      note: 'Annual revision, effective for August.',
      // A note is only kept for a pay outside the band.
      exceptionNote: 'Not needed',
    });
    ashaRevisionId = made.id;
    ashaAssignmentId = made.assignmentId;
    ashaApprovalId = made.approvalRequestId;
    expect(made.bandState).toBe('within');
    expect(await revisionRow(ashaRevisionId)).toMatchObject({
      bandState: 'within',
      exceptionNote: null,
      effectiveFrom: '2026-08-01',
      letterStatus: 'waiting_approval',
      createdBy: team.hr.userId,
    });
    expect((await assignmentRow(ashaAssignmentId)).status).toBe('pending');
  });

  it('needs a second person: the proposer and the person revised cannot approve', async () => {
    await expect(as(team.hr, (s) => approveRequest(s, ashaApprovalId))).rejects.toBeInstanceOf(
      AccessDeniedError,
    );
    await expect(as(ashaLogin, (s) => approveRequest(s, ashaApprovalId))).rejects.toThrow();
    expect((await assignmentRow(ashaAssignmentId)).status).toBe('pending');
  });

  it('shows revisions with the amount masked, in scope only', async () => {
    const rows = await as(team.hr, (s) =>
      listRevisions(s, { employmentId: team.employments.asha }),
    );
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row).toMatchObject({ id: ashaRevisionId, status: 'pending', bandState: 'within' });
    expect(row.amount).toBe(maskSensitive('salary', null));
    expect(row.place).toMatchObject({ state: 'within' });
    // Neither the old nor the new pay is anywhere in the answer.
    // The audit sequence is a bigint, which JSON cannot carry by itself.
    const text = JSON.stringify(rows, (_key, v: unknown) =>
      typeof v === 'bigint' ? String(v) : v,
    );
    expect(text).not.toContain('84000000');
    expect(text).not.toContain('72000000');
    // An HR executive of another company sees nothing of this team.
    expect(await as(otherEntityHr, (s) => listRevisions(s))).toEqual([]);
  });

  it('corrects a revision only by a later one', async () => {
    await expect(
      revise(team.employments.asha, {
        annualPay: '80000000',
        effectiveFrom: '2026-08-01',
        reason: 'correction',
        correctsRevisionId: ashaRevisionId,
      }),
    ).rejects.toMatchObject({ code: 'errors.revisions.correctionDate' });
  });

  // ------------------------------------------------------------------------------ the letter

  it('queues the letter when the revision is approved, and makes it from the template', async () => {
    await approve(ashaApprovalId);
    expect((await assignmentRow(ashaAssignmentId)).status).toBe('active');
    expect((await revisionRow(ashaRevisionId)).letterStatus).toBe('queued');

    const rendered: string[] = [];
    const renderer = {
      fontCss: '',
      render: async (input: { html: string; footerLeft?: string }) => {
        rendered.push(input.html);
        return Buffer.from(simplePdf('Pay revision letter', ['An invented letter.']));
      },
    };
    const done = await runRevisionLetters(db(), { renderer, store: storage.store });
    expect(done).toEqual({ ready: 1, waiting: 0, failed: 0 });
    const row = await revisionRow(ashaRevisionId);
    expect(row.letterStatus).toBe('ready');
    expect(row.letterSigningRequestId).not.toBeNull();
    const [doc] = await db()
      .select()
      .from(documents)
      .where(eq(documents.id, row.letterDocumentId!));
    expect(doc).toMatchObject({
      ownerEntityType: 'people.person',
      ownerEntityId: team.fx.persons.asha,
    });
    // Her own name and her own pay, before and after, and nobody else's.
    expect(rendered).toHaveLength(1);
    const html = rendered[0]!;
    expect(html).toContain(team.fx.names.asha);
    expect(html).toContain('₹7,20,000');
    expect(html).toContain('₹8,40,000');
    expect(html).toContain('₹70,000');
    for (const other of ['director', 'head', 'lead', 'bala', 'chetan', 'dev'] as const)
      expect(html).not.toContain(team.fx.names[other]);
    for (const figure of ['₹3,60,00,000', '₹2,40,00,000', '₹1,80,00,000', '₹9,60,000'])
      expect(html).not.toContain(figure);
    // Running it again makes nothing new.
    expect(await runRevisionLetters(db(), { renderer, store: storage.store })).toEqual({
      ready: 0,
      waiting: 0,
      failed: 0,
    });
  });

  it('gives the letter to the person it is for, and to nobody else, who signs it', async () => {
    const mine = await as(ashaLogin, (s) => myRevisionLetters(s));
    expect(mine).toEqual([
      {
        revisionId: ashaRevisionId,
        effectiveFrom: '2026-08-01',
        status: 'ready',
        available: true,
        signed: false,
      },
    ]);
    // Someone else's login finds no letter of Asha's.
    expect(await as(manager, (s) => myRevisionLetters(s))).toEqual([]);
    await expect(
      as(manager, (s) => revisionLetterLink(s, ashaRevisionId, { store: storage.store })),
    ).rejects.toBeInstanceOf(NotFoundError);
    const link = await as(ashaLogin, (s) =>
      revisionLetterLink(s, ashaRevisionId, { store: storage.store }),
    );
    expect(link.url).toBeTruthy();
    await expect(
      as(manager, (s) =>
        signRevisionLetter(
          s,
          { revisionId: ashaRevisionId, method: 'typed', typedName: 'Not Asha' },
          { store: storage.store },
        ),
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    await as(ashaLogin, (s) =>
      signRevisionLetter(
        s,
        { revisionId: ashaRevisionId, method: 'typed', typedName: team.fx.names.asha },
        { store: storage.store },
      ),
    );
    expect((await revisionRow(ashaRevisionId)).letterStatus).toBe('acknowledged');
    expect(await as(ashaLogin, (s) => myRevisionLetters(s))).toMatchObject([
      { signed: true, status: 'acknowledged' },
    ]);
  });

  it('writes audit entries that carry no amount', async () => {
    const rows = await db()
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityType, 'compensation.revision'));
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining([
        'compensation.revision.propose',
        'compensation.revision.letter',
        'compensation.revision.letter_signed',
      ]),
    );
    // The audit sequence is a bigint, which JSON cannot carry by itself.
    const text = JSON.stringify(rows, (_key, v: unknown) =>
      typeof v === 'bigint' ? String(v) : v,
    );
    for (const figure of ['84000000', '72000000', '120000000']) expect(text).not.toContain(figure);
  });

  // ---------------------------------------------------------------------- golden: the arrears

  it('pays the difference for the month already paid as arrears in the next run, by itself', async () => {
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-09' }),
    );
    sepRunId = run.id;
    await compute(sepRunId);
    const rows = await as(preparer, (s) => listRunPeople(s, { runId: sepRunId }));
    for (const r of rows) expect(r.resultStatus).toBe('ok');
    const asha = rows.find((r) => r.personName === team.fx.names.asha)!;
    expect(asha.flags).toContain('arrears');
    // Everyone else is untouched: no arrears flag on them.
    for (const r of rows.filter((x) => x.personId !== team.fx.persons.asha))
      expect(r.flags).not.toContain('arrears');

    const sheet = await as(preparer, (s) =>
      getPersonSheet(s, { runId: sepRunId, personId: team.fx.persons.asha }),
    );
    const arrears = sheet.sections.find((x) => x.section === 'arrears')!;
    expect(arrears).toBeDefined();
    const earning = arrears.lines.filter((l) => l.effect === 'earning');
    const byName = (suffix: string) =>
      earning.find((l) => l.code === `arrears.2026-08-01.earning.${suffix}`)!;
    // The hand-worked difference, line by line (paise).
    expect(T(byName('basic').amount)).toBe(500_000n);
    expect(T(byName('hra').amount)).toBe(200_000n);
    expect(T(byName('special').amount)).toBe(300_000n);
    expect(earning.reduce((sum, l) => sum + T(l.amount), 0n)).toBe(1_000_000n);
    expect(earning.every((l) => l.forPeriod === '2026-08-01')).toBe(true);
    // Statutory arrears, if the rules give any, are never a refund for a rise.
    for (const l of arrears.lines.filter((x) => x.effect !== 'earning'))
      expect(T(l.amount)).toBeGreaterThanOrEqual(0n);
    // A full month at the new pay (₹70,000) and the ₹10,000 of arrears.
    expect(sheet.totals.gross).toBe('8000000');
  }, 300_000);

  it('keeps those figures when the run is locked', async () => {
    const locked = await lockThrough(sepRunId, true);
    expect(locked.status).toBe('locked');
    const people = await as(preparer, (s) => runPeopleLocked(s, { runId: sepRunId }));
    const asha = people.find((p) => p.personId === team.fx.persons.asha)!;
    const arrears = asha.lines.filter(
      (l) => l.section === 'arrears' && l.effect === 'earning' && l.forPeriod === '2026-08-01',
    );
    expect(arrears.reduce((sum, l) => sum + T(l.amount), 0n)).toBe(1_000_000n);
    expect(asha.totals.gross).toBe('8000000');
  }, 300_000);

  // ---------------------------------------------------------------- correction by a new revision

  it('corrects a wrong revision with a new one that continues it, and never edits the old', async () => {
    // Bala's pay goes to ₹9,00,000 from 1 October; it was a slip, and ₹8,80,000 from 16 October is right.
    const first = await revise(team.employments.bala, {
      annualPay: '90000000',
      effectiveFrom: '2026-10-01',
      reason: 'revision',
    });
    await approve(first.approvalRequestId);
    balaFirst = { id: first.id, assignmentId: first.assignmentId };
    const second = await revise(team.employments.bala, {
      annualPay: '88000000',
      effectiveFrom: '2026-10-16',
      reason: 'correction',
      correctsRevisionId: first.id,
    });
    await approve(second.approvalRequestId);
    expect((await revisionRow(second.id)).correctsRevisionId).toBe(first.id);
    // The first stays on record, ended the day before the correction.
    expect(await assignmentRow(first.assignmentId)).toMatchObject({
      status: 'superseded',
      effectiveFrom: '2026-10-01',
      effectiveTo: '2026-10-15',
    });
    expect(await assignmentRow(second.assignmentId)).toMatchObject({
      status: 'active',
      effectiveFrom: '2026-10-16',
      effectiveTo: null,
    });
  }, 300_000);

  it('refuses at the database an edit of a revision’s date', async () => {
    expect(balaFirst).not.toBeNull();
    const text = await refusedByDatabase(
      db().execute(
        sql`update pay_revisions set effective_from = '2026-01-01' where id = ${balaFirst!.id}::uuid`,
      ),
    );
    expect(text).toMatch(/corrected by a new one/);
  });
});
