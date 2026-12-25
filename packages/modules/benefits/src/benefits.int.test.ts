import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, like, sql } from '@solarhr/db/orm';
import {
  auditLog,
  benefitCards,
  benefitClaims,
  benefitDeductions,
  benefitDependants,
  benefitEnrolmentMembers,
  benefitEsiCover,
  benefitMembers,
  benefitPremiumRecoveries,
  benefitWindows,
  periodClosePeriods,
  people,
  employmentDetails,
  payrollPayGroups,
  payrollRunPeople,
  employments,
  notifications,
  approvalRequests,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  approveRequest,
  rejectRequest,
  systemActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { storeOwnedDocument } from '@solarhr/core/documents';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { proposePayAssignment } from '@solarhr/module-compensation';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import {
  approveRun,
  createRun,
  getPersonSheet,
  getVariance,
  listPayrollInputSources,
  previewPersonPay,
  registerPayrollInputSource,
  lockRun,
  markReviewed,
  queueCompute,
  runComputeSweep,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createPayrollTeam,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  addClaimStep,
  addDependant,
  createEndorsement,
  createPolicy,
  declareLifeEvent,
  determineEsi,
  getEnrolment,
  keepCover,
  listEsiReviews,
  listClaims,
  listEnrolments,
  listMembers,
  listOutstanding,
  myBenefits,
  myClaims,
  openEnrolmentWindows,
  openWindow,
  previewEndorsement,
  previewEnrolment,
  proposeEndOfCover,
  proposeWriteOff,
  recordClaim,
  saveTerms,
  setBenefitsClockOverride,
  setPolicyStatus,
  submitEnrolment,
  withdrawEnrolment,
} from './index';
import { personFacts } from './context';
import { addEmployeeLogin, seedBenefitsForTest } from './testing';

/*
 * The board's test told as one story with invented people: HR makes a health policy; a joiner (chetan)
 * enrols with a spouse inside the joining window; another person approves; the members and the
 * deduction appear, the next payroll run deducts the share, and an exit ends cover on the policy's
 * date and stops the deduction. Along the way, who reads what is checked in the services and in the
 * database itself, for the person, the benefits administrator, payroll, the person's manager, a
 * director and an unrelated employee.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const at = (date: string, hhmm = '10:00') => new Date(zonedMs(date, hhmm, TZ));
let clock = at('2026-08-12');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
  setBenefitsClockOverride(fn);
};

const SPOUSE = 'Meera Demo-Spouse';
const SPOUSE_BORN = '1996-03-17';
const HOSPITAL = 'Sahyadri Demo Hospital';
/** A 1x1 PNG standing in for a scanned proof. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** Counts the statements sent to the database while `work` runs. */
async function countQueries(work: () => Promise<unknown>): Promise<number> {
  const original = pg.Client.prototype.query;
  let count = 0;
  pg.Client.prototype.query = function counted(this: pg.Client, ...args: unknown[]) {
    count += 1;
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof original;
  try {
    await work();
  } finally {
    pg.Client.prototype.query = original;
  }
  return count;
}

describe.skipIf(!gate.available)('benefits and insurance (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let storage: TestObjectStore;
  let preparer: Actor;
  let verifier: Actor;
  let director: Actor;
  let joiner: Actor;
  let unrelated: Actor;
  let late: Actor;
  let lowPaid: Actor;
  let policyId: string;
  let esiPolicy: string;
  let enrolmentId: string;
  let requestId: string;
  let claimId: string;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const person = (key: keyof PayrollTeam['fx']['persons']) => team.fx.persons[key];
  const rejection = async (promise: PromiseLike<unknown>) => {
    try {
      await promise;
      return null;
    } catch (error) {
      return error as { code?: string; message: string; cause?: { message?: string } };
    }
  };

  const employmentOf = async (key: keyof PayrollTeam['fx']['persons']) =>
    (
      await db()
        .select({ id: employments.id })
        .from(employments)
        .where(eq(employments.personId, person(key)))
    )[0]!.id;

  /** Pay of ₹20,000 a month (under the ESI wage limit) from a date, approved by a second person. */
  async function onEsiWages(key: 'chetan' | 'dev', from: string): Promise<void> {
    const employmentId = await employmentOf(key);
    const sent = await as(team.hr, (s) =>
      proposePayAssignment(s, employmentId, {
        annualPay: '24000000',
        effectiveFrom: from,
        reason: 'revision',
        note: 'Benefits test.',
      }),
    );
    await as(team.reviewer, (s) => approveRequest(s, sent.approvalRequestId));
  }

  async function runMonth(month: string): Promise<string> {
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month }),
    );
    await as(preparer, (s) => queueCompute(s, { runId: run.id }, { now: clock }));
    const swept = await runComputeSweep(db(), { now: clock });
    expect(swept.failed).toBe(0);
    await as(preparer, (s) => sendForVerification(s, { runId: run.id }));
    const variance = await as(verifier, (s) => getVariance(s, { runId: run.id }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length > 0)
      await as(verifier, (s) => markReviewed(s, { runId: run.id, personIds: flagged }));
    await as(verifier, (s) => verifyRun(s, { runId: run.id }));
    await as(team.reviewer, (s) => approveRun(s, { runId: run.id }));
    await as(preparer, (s) => lockRun(s, { runId: run.id }));
    return run.id;
  }

  /** The insurance lines of one person on a run's sheet. */
  async function insuranceLines(runId: string, key: 'chetan' | 'bala' | 'asha') {
    const sheet = await as(preparer, (s) => getPersonSheet(s, { runId, personId: person(key) }));
    return sheet.sections.flatMap((x) => x.lines).filter((l) => l.code.includes('src.benefits.'));
  }

  const proofFor = (actor: Actor, personId: string) =>
    as(actor, async (s) => {
      const stored = await storeOwnedDocument(
        s,
        {
          typeKey: 'benefit_proof',
          ownerEntityType: 'benefits.proof',
          ownerEntityId: personId,
          title: 'Proof for insurance',
          fileName: 'proof.png',
          mediaType: 'image/png',
          bytes: PNG,
        },
        { store: storage.store },
      );
      return stored.document.id;
    });

  /** How many times the audit says pay was previewed to learn whether ESI covers a person. */
  const checksOf = async (personId: string) =>
    (
      await db()
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(and(eq(auditLog.action, 'benefits.esi.check'), eq(auditLog.entityId, personId)))
    ).length;

  const counts = (actor: Actor, personId: string) =>
    as(actor, async (s) => {
      const count = async (
        table:
          | typeof benefitDependants
          | typeof benefitMembers
          | typeof benefitClaims
          | typeof benefitEnrolmentMembers
          | typeof benefitDeductions,
      ) =>
        (await s.tx.select({ id: table.id }).from(table).where(eq(table.personId, personId)))
          .length;
      return {
        dependants: await count(benefitDependants),
        members: await count(benefitMembers),
        claims: await count(benefitClaims),
        asked: await count(benefitEnrolmentMembers),
        deductions: await count(benefitDeductions),
      };
    });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    storage = await createTestObjectStore();
    await seedBenefitsForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'WBN', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'WBN', noBank: [] });
    const staff = (name: string, roleKey: string) =>
      createCompStaff(t, { name, roleKey }).then((x) => x.actor());
    preparer = await staff('Prema Preparer Demo-Cover', 'payroll');
    verifier = await staff('Vikram Verifier Demo-Cover', 'payroll');
    director = await staff('Divya Director Demo-Cover', 'director');
    joiner = await addEmployeeLogin(t, { name: 'Chetan Demo-Cover', personId: person('chetan') });
    unrelated = await addEmployeeLogin(t, { name: 'Asha Demo-Cover', personId: person('asha') });
    late = await addEmployeeLogin(t, { name: 'Bala Demo-Cover', personId: person('bala') });
    lowPaid = await addEmployeeLogin(t, { name: 'Dev Demo-Cover', personId: person('dev') });
    // Dev joins on 1 August on wages under the ESI limit; chetan joins on the 10th above it. Only the
    // joining date moves: the windows read it, and the attendance the team closes is unchanged.
    await db()
      .update(employmentDetails)
      .set({ dateOfJoining: '2026-08-01' })
      .where(eq(employmentDetails.employmentId, await employmentOf('dev')));
    await onEsiWages('dev', '2026-08-01');

    const created = await as(team.hr, (s) =>
      createPolicy(s, {
        kind: 'health',
        name: 'Group health 2026-27',
        insurer: 'Demo Mutual Insurance',
        policyNumber: 'DM-GH-2627',
        periodFrom: '2026-04-01',
        periodTo: '2027-03-31',
        legalEntityIds: null,
        employmentTypes: null,
        excludesEsi: true,
      }),
    );
    policyId = created.id;
    const rate = (memberClass: 'self' | 'spouse' | 'child', premium: string, employee: string) => ({
      gradeId: null,
      memberClass,
      sumInsured: '30000000',
      premium,
      employee,
    });
    await as(team.hr, (s) =>
      saveTerms(s, policyId, {
        effectiveFrom: '2026-04-01',
        covers: [
          { memberClass: 'self', minAge: null, maxAge: null, maxCount: null },
          { memberClass: 'spouse', minAge: 18, maxAge: 65, maxCount: 1 },
          { memberClass: 'child', minAge: null, maxAge: 25, maxCount: 2 },
        ],
        deductionStart: 'cover_month',
        partMonth: 'full_month',
        unpaidLeave: 'deduct',
        exitCover: 'month_end',
        rates: [
          rate('self', '1200000', '240000'),
          rate('spouse', '1500000', '360000'),
          rate('child', '600000', '120000'),
        ],
      }),
    );
    await as(team.hr, (s) => setPolicyStatus(s, policyId, 'active'));
  }, 600_000);

  afterAll(async () => {
    pin(false);
    await storage?.cleanup();
    await t?.drop();
  });

  describe('enrolling', () => {
    it('shows the person their window and, with a dependant, their own share', async () => {
      const mine = await as(joiner, (s) => myBenefits(s));
      const policy = mine.policies.find((p) => p.id === policyId)!;
      expect(policy.problem).toBeNull();
      expect(policy.window).toMatchObject({ reason: 'joining', to: '2026-09-08' });

      // A dependant needs a proof of the person's own.
      const none = as(joiner, (s) =>
        addDependant(s, {
          relationship: 'spouse',
          fullName: SPOUSE,
          dateOfBirth: SPOUSE_BORN,
          proofDocumentId: '00000000-0000-4000-8000-000000000001',
        }),
      );
      expect((await rejection(none))?.code).toBe('errors.benefits.proofRequired');
      const proofDocumentId = await proofFor(joiner, person('chetan'));
      const spouse = await as(joiner, (s) =>
        addDependant(s, {
          relationship: 'spouse',
          fullName: SPOUSE,
          dateOfBirth: SPOUSE_BORN,
          proofDocumentId,
        }),
      );
      const preview = await as(joiner, (s) =>
        previewEnrolment(s, { policyId, dependantIds: [spouse.id] }),
      );
      expect(preview.annualEmployeePaise).toBe(600_000n);
      expect(preview.monthlyEmployeePaise).toBe(50_000n);
      expect(preview.effectiveFrom).toBe('2026-08-10');
      expect(preview.lines.map((l) => l.memberClass)).toEqual(['self', 'spouse']);

      const sent = await as(joiner, (s) =>
        submitEnrolment(s, { policyId, dependantIds: [spouse.id] }),
      );
      enrolmentId = sent.id;
      requestId = sent.approvalRequestId;
      // Nothing is covered or deducted before someone else approves.
      expect(await counts(joiner, person('chetan'))).toMatchObject({ members: 0, deductions: 0 });
      const again = as(joiner, (s) => submitEnrolment(s, { policyId, dependantIds: [] }));
      expect((await rejection(again))?.code).toBe('errors.benefits.alreadyWaiting');
    });

    it('is approved by another person, and only then makes members and a deduction', async () => {
      const own = as(joiner, (s) => approveRequest(s, requestId, {}, { now: clock }));
      expect(await rejection(own)).not.toBeNull();
      await as(team.hr, (s) => approveRequest(s, requestId, {}, { now: clock }));

      const members = await as(team.hr, (s) => listMembers(s, { policyId }));
      expect(members.map((m) => [m.fullName, m.memberClass, m.coverFrom, m.coverTo])).toEqual([
        [team.fx.names.chetan, 'self', '2026-08-10', null],
        [SPOUSE, 'spouse', '2026-08-10', null],
      ]);
      const [deduction] = await db()
        .select()
        .from(benefitDeductions)
        .where(eq(benefitDeductions.personId, person('chetan')));
      expect(deduction).toMatchObject({
        annualEmployeePaise: 600_000n,
        fromDate: '2026-08-10',
        toDate: null,
      });
      const mine = await as(joiner, (s) => myBenefits(s));
      expect(mine.policies.find((p) => p.id === policyId)).toMatchObject({
        monthlyEmployeePaise: 50_000n,
        enrolment: { id: enrolmentId, status: 'approved' },
      });
    });

    it('opens outside a window only when HR opens one with a reason', async () => {
      const own = { policyId, dependantIds: [] };
      const closed = as(late, (s) => submitEnrolment(s, own));
      expect((await rejection(closed))?.code).toBe('errors.benefits.noWindow');
      await as(team.hr, (s) =>
        openWindow(s, {
          personId: person('bala'),
          policyId,
          closesOn: '2026-08-31',
          note: 'Missed the renewal while on site.',
        }),
      );
      const sent = await as(late, (s) => submitEnrolment(s, own));
      await as(team.hr, (s) => approveRequest(s, sent.approvalRequestId, {}, { now: clock }));
      expect((await as(team.hr, (s) => listMembers(s, { policyId }))).length).toBe(3);
    });
  });

  describe('ESI, before any payroll run', () => {
    it('does not offer the policy to a joiner on ESI wages', async () => {
      // Nothing is on record yet, and opening the page works nothing out.
      const before = await as(lowPaid, (s) => myBenefits(s));
      expect(before.policies.find((p) => p.id === policyId)).toMatchObject({
        problem: null,
        esi: { answer: 'unknown', checkedOn: null },
      });
      // Asking what it would cost is where payroll is asked; the answer is kept with its date.
      const preview = await as(lowPaid, (s) => previewEnrolment(s, { policyId, dependantIds: [] }));
      expect(preview.esi).toBe('covered');
      const mine = await as(lowPaid, (s) => myBenefits(s));
      expect(mine.policies.find((p) => p.id === policyId)).toMatchObject({
        problem: 'esi',
        esi: { answer: 'covered', checkedOn: '2026-08-12' },
      });
      const asked = () => checksOf(person('dev'));
      const earlier = await asked();
      const sent = as(lowPaid, (s) => submitEnrolment(s, { policyId, dependantIds: [] }));
      expect((await rejection(sent))?.code).toBe('errors.benefits.eligibility.esi');
      // Refused, and still on record that pay was previewed to find that out.
      expect(await asked()).toBe(earlier + 1);
    });

    it('offers it to a joiner above the limit', async () => {
      const preview = await as(joiner, (s) => previewEnrolment(s, { policyId, dependantIds: [] }));
      expect(preview.esi).toBe('not_covered');
    });

    it('holds an enrolment for HR where the answer is not known, assuming neither', async () => {
      const lead = team.managers.lead;
      await as(team.hr, (s) =>
        openWindow(s, {
          personId: person('lead'),
          policyId,
          closesOn: '2026-08-31',
          note: 'Asked to join late.',
        }),
      );
      const groupActive = (active: boolean) =>
        db()
          .update(payrollPayGroups)
          .set({ active })
          .where(eq(payrollPayGroups.id, team.payGroupId));
      // Without a pay group there is no pay to work the answer out from.
      await groupActive(false);
      const sent = await as(lead, (s) => submitEnrolment(s, { policyId, dependantIds: [] }));
      const held = await as(team.hr, (s) => getEnrolment(s, sent.id));
      expect(held).toMatchObject({ status: 'pending', holdReason: 'esi_unknown' });
      await groupActive(true);
      await as(lead, (s) => withdrawEnrolment(s, sent.id));
    });
  });

  describe('who reads what', () => {
    it('lets the person and the benefits administrator read, and records a claim', async () => {
      const members = await as(team.hr, (s) => listMembers(s, { policyId }));
      const spouse = members.find((m) => m.fullName === SPOUSE)!;
      const claim = await as(joiner, (s) =>
        recordClaim(s, {
          memberId: spouse.id,
          mode: 'reimbursement',
          hospital: HOSPITAL,
          admittedOn: '2026-08-11',
          dischargedOn: '2026-08-12',
          claimed: '1500000',
        }),
      );
      claimId = claim.id;
      await as(team.hr, (s) =>
        addClaimStep(s, { claimId, status: 'submitted', onDate: '2026-08-12' }),
      );
      await as(team.hr, (s) =>
        addClaimStep(s, { claimId, status: 'approved', onDate: '2026-08-12', approved: '1400000' }),
      );
      const [mine] = await as(joiner, (s) => myClaims(s));
      expect(mine).toMatchObject({
        hospital: HOSPITAL,
        status: 'approved',
        claimedPaise: 1_500_000n,
        approvedPaise: 1_400_000n,
      });
      expect(mine!.steps.map((x) => x.status)).toEqual(['intimated', 'submitted', 'approved']);
      expect((await as(team.hr, (s) => listClaims(s))).map((c) => c.id)).toEqual([claimId]);
      expect((await as(team.hr, (s) => getEnrolment(s, enrolmentId))).lines.length).toBe(2);
    });

    it('ends cover with the policy period, claims included', async () => {
      const today = clock;
      clock = at('2027-04-05');
      const members = await as(team.hr, (s) => listMembers(s, { policyId }));
      expect(members.map((m) => [m.state, m.coverTo, m.lastDay])).toEqual(
        members.map(() => ['ended', null, '2027-03-31']),
      );
      const mine = await as(joiner, (s) => myBenefits(s));
      expect(mine.policies.find((p) => p.id === policyId)).toBeUndefined();
      const after = as(joiner, (s) =>
        recordClaim(s, {
          memberId: members.find((m) => m.fullName === SPOUSE)!.id,
          mode: 'cashless',
          hospital: HOSPITAL,
          admittedOn: '2027-04-02',
          claimed: '100',
        }),
      );
      expect((await rejection(after))?.code).toBe('errors.benefits.notCoveredThen');
      clock = today;
    });

    it('refuses everyone else in the services', async () => {
      const others: [string, Actor][] = [
        ['manager', team.managers.lead],
        ['director', director],
        ['payroll', preparer],
        ['unrelated', unrelated],
      ];
      for (const [who, actor] of others) {
        for (const read of [
          (a: Actor) => as(a, (s) => listEnrolments(s)),
          (a: Actor) => as(a, (s) => listMembers(s)),
          (a: Actor) => as(a, (s) => listClaims(s)),
          (a: Actor) => as(a, (s) => previewEndorsement(s, policyId)),
          (a: Actor) => as(a, (s) => getEnrolment(s, enrolmentId)),
          (a: Actor) => as(a, (s) => withdrawEnrolment(s, enrolmentId)),
          (a: Actor) =>
            as(a, (s) =>
              addClaimStep(s, { claimId, status: 'settled', onDate: '2026-08-12', settled: '1' }),
            ),
        ]) {
          const refused = await rejection(read(actor));
          expect([
            who,
            refused instanceof AccessDeniedError || refused instanceof NotFoundError,
          ]).toEqual([who, true]);
        }
        const theirs = await as(actor, (s) => myBenefits(s));
        expect(
          JSON.stringify(theirs, (_, v) => (typeof v === 'bigint' ? String(v) : v)),
        ).not.toContain(SPOUSE);
      }
    });

    it('refuses everyone else in the database, whatever a service might forget', async () => {
      const chetan = person('chetan');
      const nothing = { dependants: 0, members: 0, claims: 0, asked: 0 };
      const all = { dependants: 1, members: 2, claims: 1, asked: 2 };
      expect(await counts(joiner, chetan)).toEqual({ ...all, deductions: 1 });
      expect(await counts(team.hr, chetan)).toEqual({ ...all, deductions: 1 });
      // Payroll (and the director, who approves payroll runs) reads the amounts and nothing else.
      expect(await counts(preparer, chetan)).toEqual({ ...nothing, deductions: 1 });
      expect(await counts(director, chetan)).toEqual({ ...nothing, deductions: 1 });
      expect(await counts(team.managers.lead, chetan)).toEqual({ ...nothing, deductions: 0 });
      expect(await counts(unrelated, chetan)).toEqual({ ...nothing, deductions: 0 });

      // Nobody else writes about the person either.
      const forged = as(unrelated, (s) =>
        s.tx.insert(benefitDependants).values({
          orgId: t.orgId,
          personId: chetan,
          relationship: 'child',
          fullName: 'Forged Demo',
          dateOfBirth: '2020-01-01',
        }),
      );
      expect((await rejection(forged))?.cause?.message ?? '').toMatch(/row-level security/);
      // The person cannot write their own cover or deduction around the approval.
      const changed = await as(joiner, (s) =>
        s.tx
          .update(benefitDeductions)
          .set({ annualEmployeePaise: 0n })
          .where(eq(benefitDeductions.personId, chetan))
          .returning({ id: benefitDeductions.id }),
      );
      expect(changed).toEqual([]);
    });

    it('keeps dependants, dates of birth and claims out of audit, notices and approval titles', async () => {
      const audits = await db()
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.orgId, t.orgId), like(auditLog.action, 'benefits.%')));
      const notices = await db()
        .select()
        .from(notifications)
        .where(eq(notifications.orgId, t.orgId));
      const titles = await db()
        .select({ title: approvalRequests.title })
        .from(approvalRequests)
        .where(eq(approvalRequests.entityType, 'benefits.enrolment'));
      const text = JSON.stringify([audits, notices, titles], (_, v) =>
        typeof v === 'bigint' ? String(v) : v,
      );
      // '2026-08-11' is the claim's admission date.
      for (const secret of [SPOUSE, SPOUSE_BORN, HOSPITAL, '1400000', '1500000', '2026-08-11'])
        expect(text).not.toContain(secret);
      expect(audits.length).toBeGreaterThan(5);
    });
  });

  describe('payroll, the insurer and an exit', () => {
    let august: string;
    let september: string;

    it('deducts the share in the next run and writes down the month it took', async () => {
      clock = at('2026-08-28');
      // 15 August is a holiday: punched as a working day it would raise claims that block the close.
      await closeAttendancePeriod(t, team, {
        from: '2026-07-26',
        to: '2026-08-25',
        holidays: ['2026-08-15'],
        now: clock,
      });
      august = await runMonth('2026-08');
      const lines = await insuranceLines(august, 'chetan');
      expect(lines.map((l) => [l.code, String(l.amount)])).toEqual([
        ['deduction.src.benefits.health', '50000'],
      ]);
      expect((await insuranceLines(august, 'bala')).map((l) => String(l.amount))).toEqual([
        '20000',
      ]);
      expect(await insuranceLines(august, 'asha')).toEqual([]);
      const taken = await db()
        .select()
        .from(benefitPremiumRecoveries)
        .where(eq(benefitPremiumRecoveries.personId, person('chetan')));
      expect(taken.map((r) => [r.month, r.billedPaise, r.amountPaise, r.runId])).toEqual([
        ['2026-08-01', 50_000n, 50_000n, august],
      ]);
    }, 900_000);

    it('lists the additions for the insurer once', async () => {
      const list = await as(team.hr, (s) => createEndorsement(s, policyId));
      expect(list).toMatchObject({ number: 1, additions: 3, deletions: 0 });
      expect((await rejection(as(team.hr, (s) => createEndorsement(s, policyId))))?.code).toBe(
        'errors.benefits.nothingToSend',
      );
    });

    it('ends cover on the date the policy says when the person leaves, and stops the deduction', async () => {
      clock = at('2026-09-28');
      await closeAttendancePeriod(t, team, { from: '2026-08-26', to: '2026-09-25', now: clock });
      // Leaving on the 27th; this policy covers to the end of the month of leaving.
      await db()
        .update(employments)
        .set({ endDate: '2026-09-27' })
        .where(and(eq(employments.personId, person('bala')), sql`${employments.endDate} is null`));
      const bala = (await as(team.hr, (s) => listMembers(s, { policyId }))).find(
        (m) => m.personId === person('bala'),
      )!;
      expect(bala.coverTo).toBe('2026-09-30');
      const lines = await as(team.hr, (s) => previewEndorsement(s, policyId));
      expect(lines.map((l) => [l.action, l.fullName, l.effectiveDate])).toEqual([
        ['delete', team.fx.names.bala, '2026-09-30'],
      ]);

      // Chetan's pay falls under the ESI limit from September.
      await onEsiWages('chetan', '2026-09-01');
      september = await runMonth('2026-09');
      expect((await insuranceLines(september, 'chetan')).map((l) => String(l.amount))).toEqual([
        '50000',
      ]);
      expect((await insuranceLines(september, 'bala')).map((l) => String(l.amount))).toEqual([
        '20000',
      ]);

      // The month after, nothing is asked for the person who left.
      const source = listPayrollInputSources().find((x) => x.key === 'benefits')!;
      const [job] = await db()
        .select({ id: employments.id })
        .from(employments)
        .where(eq(employments.personId, person('bala')));
      const october = await as(preparer, (s) =>
        source.load(s, {
          run: {
            id: september,
            kind: 'regular',
            legalEntityId: '00000000-0000-4000-8000-000000000001',
            periodFrom: '2026-10-01',
            periodTo: '2026-10-31',
            payDate: '2026-10-31',
          },
          people: [{ personId: person('bala'), employmentId: job!.id }],
          purpose: 'read',
        }),
      );
      expect(october.get(person('bala'))).toBeUndefined();
    }, 900_000);

    it('tells HR when a member comes under ESI, and ends nothing until HR decides', async () => {
      const chetan = person('chetan');
      const reviews = await as(team.hr, (s) => listEsiReviews(s));
      expect(reviews.map((r) => [r.personId, r.covered])).toEqual([[chetan, true]]);
      const mine = async () =>
        (await as(team.hr, (s) => listMembers(s, { policyId }))).filter(
          (m) => m.personId === chetan,
        );
      expect((await mine()).map((m) => m.coverTo)).toEqual([null, null]);
      expect(await rejection(as(preparer, (s) => listEsiReviews(s)))).toBeInstanceOf(
        AccessDeniedError,
      );

      // HR's Home asks for this list: more people waiting cost no more statements.
      const read = () => as(team.hr, (s) => listEsiReviews(s));
      const one = await countQueries(read);
      const flagBala = (changedOn: string | null) =>
        db()
          .update(benefitEsiCover)
          .set({ changedOn })
          .where(eq(benefitEsiCover.personId, person('bala')));
      await flagBala('2026-09-30');
      expect(await read()).toHaveLength(2);
      expect(await countQueries(read)).toBe(one);
      await flagBala(null);

      await as(team.hr, (s) => keepCover(s, chetan));
      expect(await as(team.hr, (s) => listEsiReviews(s))).toEqual([]);

      // A policy that people are paying for is not closed.
      const close = () => as(team.hr, (s) => setPolicyStatus(s, policyId, 'closed'));
      expect((await rejection(close()))?.code).toBe('errors.benefits.policyHasCover');

      // Nor from inside a month already charged for: nothing refunds a deduction.
      const inside = as(team.hr, (s) =>
        proposeEndOfCover(s, { personId: chetan, policyId, from: '2026-09-30' }),
      );
      expect((await rejection(inside))?.code).toBe('errors.benefits.endDateBilled');

      // Or HR proposes ending it, and a second person approves.
      const sent = await as(team.hr, (s) =>
        proposeEndOfCover(s, { personId: chetan, policyId, from: '2026-10-01' }),
      );
      expect((await mine()).map((m) => m.coverTo)).toEqual([null, null]);
      await as(team.reviewer, (s) => approveRequest(s, sent.approvalRequestId, {}, { now: clock }));
      expect((await mine()).map((m) => m.coverTo)).toEqual(['2026-09-30', '2026-09-30']);
      // The cover runs to the 30th: until then it is still in use.
      expect((await rejection(close()))?.code).toBe('errors.benefits.policyHasCover');
    });
  });

  describe('what Home asks of this module', () => {
    it('takes the same number of statements however many policies and windows there are', async () => {
      await as(team.hr, (s) =>
        openWindow(s, {
          personId: person('asha'),
          policyId: null,
          closesOn: '2026-10-15',
          note: 'Checking what Home reads.',
        }),
      );
      const read = () => as(unrelated, (s) => openEnrolmentWindows(s));
      expect(await read()).toHaveLength(1);
      expect(await countQueries(read)).toBeGreaterThan(5);
      const before = await countQueries(read);
      const page = () => as(unrelated, (s) => myBenefits(s));
      const pageBefore = await countQueries(page);

      for (const [kind, policyNumber] of [
        ['accident', 'DM-PA-2627'],
        ['term', 'DM-TL-2627'],
        ['accident', 'DM-PA-2628'],
      ] as const) {
        const { id } = await as(team.hr, (s) =>
          createPolicy(s, {
            kind,
            name: `Cover ${policyNumber}`,
            insurer: 'Demo Mutual Insurance',
            policyNumber,
            periodFrom: '2026-04-01',
            periodTo: '2027-03-31',
            legalEntityIds: null,
            employmentTypes: null,
            excludesEsi: false,
          }),
        );
        await as(team.hr, (s) =>
          saveTerms(s, id, {
            effectiveFrom: '2026-04-01',
            covers: [{ memberClass: 'self', minAge: null, maxAge: null, maxCount: null }],
            deductionStart: 'cover_month',
            partMonth: 'full_month',
            unpaidLeave: 'deduct',
            exitCover: 'month_end',
            rates: [
              {
                gradeId: null,
                memberClass: 'self',
                sumInsured: '100',
                premium: '100',
                employee: '100',
              },
            ],
          }),
        );
        await as(team.hr, (s) => setPolicyStatus(s, id, 'active'));
      }
      expect(await read()).toHaveLength(4);
      expect(await countQueries(read)).toBe(before);
      expect(await countQueries(page)).toBe(pageBefore);
    });

    it('opens My benefits without building a pay preview', async () => {
      // A preview asks every payroll input source; this one only counts the times it is asked.
      let previews = 0;
      registerPayrollInputSource({
        key: 'zz_spy',
        label: 'Counts previews (test)',
        async load() {
          previews += 1;
          return new Map();
        },
      });
      const own = async (actor: Actor) => {
        await as(actor, (s) => myBenefits(s));
        await as(actor, (s) => myClaims(s));
        await as(actor, (s) => openEnrolmentWindows(s));
      };
      // Someone with a window open, a member, and someone under ESI.
      for (const actor of [unrelated, joiner, lowPaid]) await own(actor);
      expect(previews).toBe(0);
      // The counts for the handoff, one person with cover and one with a window.
      const counts: number[] = [];
      for (const actor of [joiner, unrelated])
        counts.push(
          await countQueries(() => as(actor, (s) => myBenefits(s))),
          await countQueries(() => as(actor, (s) => myClaims(s))),
        );
      process.stdout.write(
        `\n::notice title=My benefits queries::member overview ${counts[0]}, claims ${counts[1]}; with a window overview ${counts[2]}, claims ${counts[3]}\n`,
      );
      expect(Math.max(...counts)).toBeLessThan(60);
      // The control: a decision does build one.
      await as(unrelated, (s) => previewEnrolment(s, { policyId, dependantIds: [] }));
      expect(previews).toBeGreaterThan(0);
    });
  });

  describe('after the exit', () => {
    const outstanding = () => as(team.hr, (s) => listOutstanding(s));

    it('keeps a leaver’s unpaid share on record until a second person writes it off', async () => {
      clock = at('2026-10-05');
      const bala = person('bala');
      expect(await outstanding()).toEqual([]);
      // As a locked run leaves it when the final pay bears only part of the month it billed.
      await db()
        .update(benefitPremiumRecoveries)
        .set({ amountPaise: 5_000n })
        .where(
          and(
            eq(benefitPremiumRecoveries.personId, bala),
            eq(benefitPremiumRecoveries.month, '2026-09-01'),
          ),
        );
      const owed = {
        personId: bala,
        policyId,
        amountPaise: 15_000n,
        leftOn: '2026-09-27',
        waiting: false,
        canWriteOff: true,
      };
      expect(await outstanding()).toMatchObject([owed]);
      expect(await rejection(as(preparer, (s) => listOutstanding(s)))).toBeInstanceOf(
        AccessDeniedError,
      );

      // A transfer is one employment: a change made after it is owed once, with what came before.
      const [first] = await db().select().from(employments).where(eq(employments.personId, bala));
      const job = { orgId: t.orgId, personId: bala, positionId: team.fx.seats.vacant };
      // When the exit was first recorded: before September's run was locked.
      const recorded = first!.updatedAt;
      const [moved] = await db()
        .insert(employments)
        .values({ ...job, startDate: '2026-09-01', endDate: '2026-09-27', updatedAt: recorded })
        .returning();
      const [septembers] = await db()
        .select({ runId: benefitPremiumRecoveries.runId })
        .from(benefitPremiumRecoveries)
        .where(
          and(
            eq(benefitPremiumRecoveries.personId, bala),
            eq(benefitPremiumRecoveries.month, '2026-09-01'),
          ),
        );
      await db()
        .update(employments)
        .set({ endDate: '2026-08-31', continuedByEmploymentId: moved!.id })
        .where(eq(employments.id, first!.id));
      const [before] = await db()
        .select()
        .from(benefitDeductions)
        .where(eq(benefitDeductions.personId, bala));
      const row = { ...before!, id: undefined, createdAt: undefined, updatedAt: undefined };
      const close = (id: string, toDate: string | null) =>
        db().update(benefitDeductions).set({ toDate }).where(eq(benefitDeductions.id, id));
      await close(before!.id, '2026-08-31');
      const [after] = await db()
        .insert(benefitDeductions)
        .values({ ...row, employmentId: moved!.id, fromDate: '2026-09-01', toDate: null })
        .returning();
      await db()
        .update(benefitPremiumRecoveries)
        .set({ deductionId: after!.id })
        .where(
          and(
            eq(benefitPremiumRecoveries.personId, bala),
            eq(benefitPremiumRecoveries.month, '2026-09-01'),
          ),
        );
      // Moved, and no locked run has paid the employment they left from: too early.
      expect(await outstanding()).toMatchObject([{ ...owed, canWriteOff: false }]);
      expect(await outstanding()).toHaveLength(1);
      // As September's run records it when it pays them in the new employment. (A locked run's rows
      // are frozen; the test sets its cases up past that.)
      const asRunRecorded = (change: { employmentId?: string; mode?: string }) =>
        db().transaction(async (tx) => {
          await tx.execute(sql`set local session_replication_role = replica`);
          await tx
            .update(payrollRunPeople)
            .set(change)
            .where(
              and(
                eq(payrollRunPeople.runId, septembers!.runId!),
                eq(payrollRunPeople.personId, bala),
              ),
            );
        });
      await asRunRecorded({ employmentId: moved!.id });
      expect(await outstanding()).toMatchObject([owed]);

      // Taken on again: what the new employment owes is not the leaver's.
      const [again] = await db()
        .insert(employments)
        .values({ ...job, startDate: '2026-09-28' })
        .returning();
      await close(after!.id, '2026-09-27');
      const [rehired] = await db()
        .insert(benefitDeductions)
        .values({ ...row, employmentId: again!.id, fromDate: '2026-09-28', toDate: null })
        .returning();
      // Billed by a run that did not bill this month for them: August's.
      const [augusts] = await db()
        .select({ runId: benefitPremiumRecoveries.runId })
        .from(benefitPremiumRecoveries)
        .where(
          and(
            eq(benefitPremiumRecoveries.personId, bala),
            eq(benefitPremiumRecoveries.month, '2026-08-01'),
          ),
        );
      await db().insert(benefitPremiumRecoveries).values({
        orgId: t.orgId,
        deductionId: rehired!.id,
        personId: bala,
        policyId,
        month: '2026-09-01',
        runId: augusts!.runId,
        billedPaise: 20_000n,
        amountPaise: 0n,
      });
      expect(await outstanding()).toMatchObject([owed]);
      await db()
        .delete(benefitPremiumRecoveries)
        .where(eq(benefitPremiumRecoveries.deductionId, rehired!.id));
      await db().delete(benefitDeductions).where(eq(benefitDeductions.id, rehired!.id));
      await db().delete(employments).where(eq(employments.id, again!.id));
      await close(after!.id, null);

      const ask = () => as(team.hr, (s) => proposeWriteOff(s, { personId: bala, policyId }));
      // Not before their final pay is locked. A one-off run (a bonus) is not it.
      await asRunRecorded({ mode: 'one_off' });
      expect(await outstanding()).toMatchObject([{ canWriteOff: false }]);
      expect((await rejection(ask()))?.code).toBe('errors.benefits.writeOffTooEarly');
      // A pay group switched off says nothing about what will be run later.
      const groupActive = (active: boolean) =>
        db()
          .update(payrollPayGroups)
          .set({ active })
          .where(eq(payrollPayGroups.id, team.payGroupId));
      await groupActive(false);
      expect(await outstanding()).toMatchObject([{ canWriteOff: false }]);
      await groupActive(true);
      // HR may state that no run ever will: the approver reads why, and may say no.
      const why = 'Left without working the month; no pay is due to them.';
      const stated = await as(team.hr, (s) =>
        proposeWriteOff(s, { personId: bala, policyId, noPayRunReason: why }),
      );
      expect((await as(team.hr, (s) => getEnrolment(s, stated.id))).windowNote).toBe(why);
      await as(team.reviewer, (s) =>
        rejectRequest(
          s,
          stated.approvalRequestId,
          { comment: 'A run is still to come.' },
          { now: clock },
        ),
      );
      await asRunRecorded({ mode: 'full' });
      // Nor is a run locked before the exit was recorded.
      const recordedAt = (updatedAt: Date) =>
        db().update(employments).set({ updatedAt }).where(eq(employments.id, moved!.id));
      await recordedAt(new Date());
      expect(await outstanding()).toMatchObject([{ canWriteOff: false }]);
      await recordedAt(recorded);
      expect(await outstanding()).toMatchObject([owed]);
      const sent = await ask();
      expect((await rejection(ask()))?.code).toBe('errors.benefits.alreadyWaiting');
      expect(await outstanding()).toMatchObject([{ ...owed, waiting: true }]);
      expect((await as(team.hr, (s) => getEnrolment(s, sent.id))).writeOffPaise).toBe(15_000n);
      const own = as(team.hr, (s) => approveRequest(s, sent.approvalRequestId, {}, { now: clock }));
      expect(await rejection(own)).not.toBeNull();
      await as(team.reviewer, (s) => approveRequest(s, sent.approvalRequestId, {}, { now: clock }));

      expect(await outstanding()).toEqual([]);
      const written = await db()
        .select()
        .from(benefitPremiumRecoveries)
        .where(eq(benefitPremiumRecoveries.enrolmentId, sent.id));
      expect(written.map((r) => [r.month, r.amountPaise, r.writtenOffPaise, r.runId])).toEqual([
        ['2026-09-01', 0n, 15_000n, null],
      ]);
    });

    it('shows the approver the life event, and lets a proof serve one event only', async () => {
      const lead = team.managers.lead;
      // Filed by HR for them: the proof is the person's whoever uploads it.
      const proofDocumentId = await proofFor(team.hr, person('lead'));
      const declare = (eventDate: string) =>
        as(lead, (s) => declareLifeEvent(s, { event: 'marriage', eventDate, proofDocumentId }));
      // The window is 30 days from the event, so an older date opens nothing.
      expect((await rejection(declare('2026-09-01')))?.code).toBe('errors.benefits.eventTooOld');
      await declare('2026-10-01');
      expect((await rejection(declare('2026-10-02')))?.code).toBe('errors.benefits.proofUsed');
      // Twice at once, both past the first look: the second is still told in words.
      const other = await proofFor(team.hr, person('lead'));
      const send = () =>
        as(lead, (s) =>
          declareLifeEvent(s, {
            event: 'marriage',
            eventDate: '2026-10-01',
            proofDocumentId: other,
          }),
        );
      const twice = await Promise.allSettled([send(), send()]);
      expect(twice.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(twice.find((x) => x.status === 'rejected')).toMatchObject({
        reason: { code: 'errors.benefits.proofUsed' },
      });

      const sent = await as(lead, (s) => submitEnrolment(s, { policyId, dependantIds: [] }));
      expect(await as(team.hr, (s) => getEnrolment(s, sent.id))).toMatchObject({
        windowReason: 'life_event',
        effectiveFrom: '2026-10-01',
        lifeEvent: { event: 'marriage', date: '2026-10-01' },
      });
      // Nor is a policy closed with a request waiting on it.
      const close = as(team.hr, (s) => setPolicyStatus(s, policyId, 'closed'));
      expect((await rejection(close))?.code).toBe('errors.benefits.policyHasRequests');
      await as(lead, (s) => withdrawEnrolment(s, sent.id));
    });

    /** A second policy with its own terms, so that the health policy's story stays as it is. */
    async function addPolicy(
      kind: 'health' | 'accident',
      policyNumber: string,
      excludesEsi: boolean,
    ): Promise<string> {
      const { id } = await as(team.hr, (s) =>
        createPolicy(s, {
          kind,
          name: `Cover ${policyNumber}`,
          insurer: 'Demo Mutual Insurance',
          policyNumber,
          periodFrom: '2026-04-01',
          periodTo: '2027-03-31',
          legalEntityIds: null,
          employmentTypes: null,
          excludesEsi,
        }),
      );
      await as(team.hr, (s) => saveTerms(s, id, selfTerms('2026-04-01', 'full_month')));
      await as(team.hr, (s) => setPolicyStatus(s, id, 'active'));
      return id;
    }

    const selfTerms = (effectiveFrom: string, partMonth: 'full_month' | 'daily') => ({
      effectiveFrom,
      covers: [{ memberClass: 'self' as const, minAge: null, maxAge: null, maxCount: null }],
      deductionStart: 'cover_month' as const,
      partMonth,
      unpaidLeave: 'deduct' as const,
      exitCover: 'month_end' as const,
      rates: [
        {
          gradeId: null,
          memberClass: 'self' as const,
          sumInsured: '100000',
          premium: '1000',
          employee: '1000',
        },
      ],
    });

    const approveBy = (actor: Actor, requestId: string) =>
      as(actor, (s) => approveRequest(s, requestId, {}, { now: clock }));

    it('takes a check that failed for no answer, and missing pay settings for not known', async () => {
      const lead = team.managers.lead;
      let wrong: Error | null = new Error('no connection');
      registerPayrollInputSource({
        key: 'zz_fail',
        label: 'Fails when told to (test)',
        async load() {
          if (wrong) throw wrong;
          return new Map();
        },
      });
      // Switched off again whatever happens here: the tests after this one ask payroll too.
      try {
        const failed = await as(lead, (s) => submitEnrolment(s, { policyId, dependantIds: [] }));
        const read = (id: string) => as(team.hr, (s) => getEnrolment(s, id));
        expect((await read(failed.id)).holdReason).toBe('esi_check_failed');
        const before = await checksOf(person('lead'));
        const approve = approveBy(team.hr, failed.approvalRequestId);
        expect((await rejection(approve))?.code).toBe('errors.benefits.esiCheckFailed');
        expect((await read(failed.id)).status).toBe('pending');
        expect(await checksOf(person('lead'))).toBe(before + 1);
        await as(lead, (s) => withdrawEnrolment(s, failed.id));

        // Payroll with no settings to work from is not a fault: HR checks, and may approve.
        wrong = new ConflictError('errors.payrollRun.noSettings');
        esiPolicy = await addPolicy('health', 'DM-ESI-2627', true);
        const held = await as(lead, (s) =>
          submitEnrolment(s, { policyId: esiPolicy, dependantIds: [] }),
        );
        expect((await read(held.id)).holdReason).toBe('esi_unknown');
        await approveBy(team.hr, held.approvalRequestId);
        expect((await read(held.id)).status).toBe('approved');
      } finally {
        wrong = null;
      }
    });

    it('keeps an ESI review waiting while cover it is about goes on', async () => {
      const lead = team.managers.lead;
      const id = person('lead');
      const accident = await addPolicy('accident', 'DM-PA-LEAD', false);
      const sent = await as(lead, (s) =>
        submitEnrolment(s, { policyId: accident, dependantIds: [] }),
      );
      await approveBy(team.hr, sent.approvalRequestId);
      await db()
        .update(benefitEsiCover)
        .set({ covered: true, changedOn: '2026-10-05' })
        .where(eq(benefitEsiCover.personId, id));
      const waiting = async () =>
        (await as(team.hr, (s) => listEsiReviews(s))).map((r) => r.personId);
      expect(await waiting()).toEqual([id]);

      const member = (await as(team.hr, (s) => listMembers(s, { policyId: accident })))[0]!;
      await as(lead, (s) =>
        recordClaim(s, {
          memberId: member.id,
          mode: 'cashless',
          hospital: HOSPITAL,
          admittedOn: '2026-10-03',
          claimed: '100',
        }),
      );
      const end = (policy: string, from: string) =>
        as(team.hr, (s) => proposeEndOfCover(s, { personId: id, policyId: policy, from }));
      // Cover does not end before an admission that is claimed for.
      expect((await rejection(end(accident, '2026-10-02')))?.code).toBe(
        'errors.benefits.endDateClaim',
      );
      await approveBy(team.reviewer, (await end(accident, '2026-10-04')).approvalRequestId);
      expect(await waiting()).toEqual([id]);
      await approveBy(team.reviewer, (await end(esiPolicy, '2026-10-05')).approvalRequestId);
      expect(await waiting()).toEqual([]);
    });

    it('keeps the part-month rule once anyone is paying, though amounts may change', async () => {
      const change = as(team.hr, (s) => saveTerms(s, policyId, selfTerms('2026-11-01', 'daily')));
      expect((await rejection(change))?.code).toBe('errors.benefits.partMonthFixed');
    });
  });

  describe('every benefit table, in the database', () => {
    type Sees = 'all' | 'none';
    /* In order: the person, HR, payroll, a director, the person's manager, a colleague. */
    const PRIVATE: Sees[] = ['all', 'all', 'none', 'none', 'none', 'none'];
    const PAY: Sees[] = ['all', 'all', 'all', 'all', 'none', 'none'];
    const HR_ONLY: Sees[] = ['none', 'all', 'none', 'none', 'none', 'none'];
    const COMPANY: Sees[] = ['all', 'all', 'all', 'all', 'all', 'all'];
    const EXPECTED: Record<string, Sees[]> = {
      benefit_settings: COMPANY,
      benefit_policies: COMPANY,
      benefit_policy_versions: COMPANY,
      benefit_policy_rates: COMPANY,
      benefit_endorsements: HR_ONLY,
      benefit_endorsement_lines: HR_ONLY,
      benefit_dependants: PRIVATE,
      benefit_windows: PRIVATE,
      benefit_enrolments: PRIVATE,
      benefit_enrolment_members: PRIVATE,
      benefit_members: PRIVATE,
      benefit_cards: PRIVATE,
      benefit_claims: PRIVATE,
      benefit_claim_events: PRIVATE,
      benefit_deductions: PAY,
      benefit_premium_recoveries: PAY,
      benefit_esi_cover: PAY,
    };

    it('shows each role what it may read and no more, whatever table is added', async () => {
      const chetan = person('chetan');
      // The two kinds of row the story has not made for this person.
      await db().insert(benefitWindows).values({
        orgId: t.orgId,
        personId: chetan,
        reason: 'life_event',
        event: 'birth',
        eventDate: '2026-10-01',
        opensOn: '2026-10-05',
        closesOn: '2026-10-05',
        proofDocumentId: crypto.randomUUID(),
      });
      const [member] = await db()
        .select({ id: benefitMembers.id })
        .from(benefitMembers)
        .where(eq(benefitMembers.personId, chetan))
        .limit(1);
      await db().insert(benefitCards).values({
        orgId: t.orgId,
        memberId: member!.id,
        personId: chetan,
        documentId: crypto.randomUUID(),
      });

      const tables = await db().execute<{ name: string; personal: boolean }>(
        sql`select t.tablename as name, exists (
              select 1 from information_schema.columns c
              where c.table_name = t.tablename and c.column_name = 'person_id') as personal
            from pg_tables t
            where t.schemaname = 'public' and starts_with(t.tablename, 'benefit_')`,
      );
      expect(tables.rows.map((x) => x.name).sort()).toEqual(Object.keys(EXPECTED).sort());

      const actors = [joiner, team.hr, preparer, director, team.managers.lead, unrelated];
      const seen: Record<string, string[]> = {};
      for (const { name, personal } of tables.rows) {
        const rows = sql`select count(*)::int as n from ${sql.identifier(name)}
          ${personal ? sql`where person_id = ${chetan}` : sql``}`;
        const total = (await db().execute<{ n: number }>(rows)).rows[0]!.n;
        expect([name, total > 0]).toEqual([name, true]);
        seen[name] = [];
        for (const actor of actors) {
          const n = (await as(actor, (s) => s.tx.execute<{ n: number }>(rows))).rows[0]!.n;
          seen[name].push(n === total ? 'all' : n === 0 ? 'none' : `${n} of ${total}`);
        }
      }
      expect(seen).toEqual(EXPECTED);
    });

    it('lets nobody repoint a card, or write anything off without the approval', async () => {
      const chetan = person('chetan');
      const repoint = as(joiner, (s) =>
        s.tx
          .update(benefitCards)
          .set({ documentId: crypto.randomUUID() })
          .where(eq(benefitCards.personId, chetan)),
      );
      expect((await rejection(repoint))?.cause?.message ?? '').toMatch(/permission denied/);
      const [row] = await db()
        .select()
        .from(benefitPremiumRecoveries)
        .where(sql`${benefitPremiumRecoveries.enrolmentId} is not null`)
        .limit(1);
      const forged = as(team.hr, (s) =>
        s.tx.insert(benefitPremiumRecoveries).values({
          orgId: t.orgId,
          deductionId: row!.deductionId,
          personId: row!.personId,
          policyId,
          month: '2026-08-01',
          enrolmentId: row!.enrolmentId,
          billedPaise: 0n,
          amountPaise: 0n,
          writtenOffPaise: 1n,
        }),
      );
      expect((await rejection(forged))?.cause?.message ?? '').toMatch(/row-level security/);
    });

    it('closes a policy once nothing hangs on it', async () => {
      await as(team.hr, (s) => setPolicyStatus(s, policyId, 'closed'));
    });
  });

  // Last in the file: it adds a person without pay and a source that can fail.
  describe('asking whether ESI covers a person', () => {
    /** Every table of the database: how many rows, and a hash of all of them. */
    async function everyRow(): Promise<Record<string, string>> {
      const tables = await db().execute<{ name: string }>(
        sql`select tablename as name from pg_tables where schemaname = 'public' order by tablename`,
      );
      const out: Record<string, string> = {};
      for (const { name } of tables.rows) {
        const found = await db().execute<{ mark: string }>(
          sql`select count(*)::text || ':' ||
                coalesce(md5(string_agg(md5(x::text), '' order by md5(x::text))), '') as mark
              from ${sql.identifier(name)} x`,
        );
        out[name] = found.rows[0]!.mark;
      }
      return out;
    }
    const changed = (a: Record<string, string>, b: Record<string, string>) =>
      Object.keys({ ...a, ...b }).filter((name) => a[name] !== b[name]);
    const entries = () => db().select().from(auditLog);

    /** Asks, and expects the database to differ by one entry saying who asked about whom. */
    async function askLeavingOneEntry(personId: string, answer: string) {
      const before = await everyRow();
      const had = new Set((await entries()).map((x) => x.id));
      expect(await ask(personId)).toBe(answer);
      expect(changed(before, await everyRow())).toEqual(['audit_log']);
      const added = (await entries()).filter((x) => !had.has(x.id));
      expect(added).toMatchObject([
        {
          action: 'benefits.esi.check',
          entityId: personId,
          actorUserId: team.hr.userId,
          before: null,
          after: null,
          metadata: { why: 'pay previewed to learn ESI status' },
        },
      ]);
    }

    const TODAY = '2026-10-05';
    const ask = (personId: string) =>
      as(team.hr, async (s) => {
        const facts = await personFacts(s, personId, TODAY);
        const answer = await determineEsi(s, facts!, TODAY);
        // The caller's own transaction goes on working afterwards.
        expect(await s.tx.select({ id: people.id }).from(people).limit(1)).toHaveLength(1);
        return answer;
      });

    beforeAll(async () => {
      // October's attendance periods are not there yet, so a pay preview has something to write.
      await db()
        .delete(periodClosePeriods)
        .where(
          and(
            eq(periodClosePeriods.legalEntityId, team.fx.entityId),
            sql`${periodClosePeriods.fromDate} >= '2026-09-26'`,
          ),
        );
    });

    it('leaves only that entry for a person with pay set up', async () => {
      expect(Object.keys(await everyRow()).length).toBeGreaterThan(100);
      await askLeavingOneEntry(person('chetan'), 'covered');
    });

    it('leaves only that entry for a person with no pay, who is not known', async () => {
      const [someone] = await db()
        .insert(people)
        .values({ orgId: t.orgId, fullName: 'Nopay Demo-Cover' })
        .returning({ id: people.id });
      await db().insert(employments).values({
        orgId: t.orgId,
        personId: someone!.id,
        positionId: team.fx.seats.vacant,
        startDate: '2026-10-01',
      });
      await askLeavingOneEntry(someone!.id, 'unknown');
    });

    it('leaves only that entry when the check fails half-way, after writing', async () => {
      let reached = 0;
      registerPayrollInputSource({
        key: 'zz_halfway',
        label: 'Fails part of the way (test)',
        async load(s) {
          reached += 1;
          await s.audit({
            action: 'test.halfway',
            entityType: 'test.halfway',
            entityId: person('chetan'),
          });
          throw new Error('half way');
        },
      });
      await askLeavingOneEntry(person('chetan'), 'failed');
      expect(reached).toBe(1);
    });

    it('would see a write: the same preview without the rollback leaves period rows', async () => {
      // The failing source is still registered: skip it here.
      const before = await everyRow();
      await withScope(db(), systemActor(t.orgId), (s) =>
        previewPersonPay(s, {
          payGroupId: team.payGroupId,
          month: '2026-10',
          personId: person('chetan'),
          skipSources: ['zz_halfway'],
        }),
      );
      expect(changed(before, await everyRow())).toEqual(
        expect.arrayContaining(['audit_log', 'period_close_periods']),
      );
    });
  });
});
