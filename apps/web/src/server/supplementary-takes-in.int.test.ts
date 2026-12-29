import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from '@solarhr/db/orm';
import { approvalRequests, employments } from '@solarhr/db';
import {
  approveRequest,
  loadActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import {
  createPolicy,
  openWindow,
  saveTerms,
  setBenefitsClockOverride,
  setPolicyStatus,
  submitEnrolment,
} from '@solarhr/module-benefits';
import { seedBenefits } from '@solarhr/module-benefits/seed';
import {
  approveCycle,
  computeCycleNow,
  createCycle,
  createScheme,
  enterInput,
  sendForVerification as sendCycle,
  setIncentivesClockOverride,
  verifyCycle,
  type SchemeSpec,
} from '@solarhr/module-incentives';
import { seedIncentives } from '@solarhr/module-incentives/seed';
import { createRun, getPersonSheet, listRunPeople } from '@solarhr/module-payroll-run';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import { approveBonusRun } from '@solarhr/module-settlements';
import { startClaimsStory, type Kit } from '@solarhr/module-settlements/claims-kit';
import { at, pinAllClocks } from '@solarhr/module-settlements/testing';

/*
 * A supplementary run takes in by itself whoever the month still owes and no decision keeps out,
 * whatever it has to pay them: here four people recorded after January's run was made, one owed a
 * statutory bonus, one an incentive on the off-cycle route, one with an insurance premium to deduct,
 * and one leaving with an approved settlement. Invented people, fixed dates, pinned clocks.
 */

const gate = await databaseTestGate();

const SPEC: SchemeSpec = {
  measureKey: 'units',
  eligibleDepartments: '',
  eligibleGrades: '',
  eligibleDesignations: '',
  eligiblePeople: '',
  noticeEligible: false,
  rounding: 'nearest',
  capPerCycle: '0',
  capPerYear: '0',
  capYear: 'fy',
  cycle: 'monthly',
  cycleAnchor: '2026-12-01',
  payComponent: 'incentive',
  personPart: 'by_day',
  cutoffDay: 1,
  shortCycle: 'prorate',
  slabMode: 'all_units',
  slabs: [{ upTo: null, rate: '1000' }],
};

describe.skipIf(!gate.available)('whom a supplementary run takes in (database)', () => {
  let k: Kit;
  let runId = '';
  const db = () => k.t.client.db;
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db(), actor, work);
  const pin = () => {
    k.setClock('2027-01-28');
    setIncentivesClockOverride(() => at('2027-01-28'));
    setBenefitsClockOverride(() => at('2027-01-28'));
  };
  /** An actor as it is now: the modules seeded after it was made have given its role more. */
  const reload = (actor: Actor) =>
    loadActor(db(), { orgId: k.t.orgId, userId: actor.userId!, on: '2027-01-28' });
  const person = (key: 'asha' | 'lead' | 'chetan' | 'bala') => k.st.team.fx.persons[key];

  beforeAll(async () => {
    k = await startClaimsStory('TKI');
    await seedIncentives(db(), k.t.orgId);
    await seedBenefits(db(), k.t.orgId);
    await as(k.st.approver, (s) => approveBonusRun(s, { runId: k.bonusRunId }));
    pin();
    await k.closeMonth('2026-12-26', '2027-01-25');
    const now = at('2027-01-28');
    const hr = await reload(k.st.team.hr);
    const admin = await reload(k.st.team.admin);
    const reviewer = await reload(k.st.team.reviewer);
    const chetan = await reload(k.st.employees.chetan);

    // None of the four is on record when January's run is made.
    const late = (['asha', 'lead', 'chetan', 'bala'] as const).map(
      (key) => k.st.team.employments[key],
    );
    const starts = await db()
      .select({ id: employments.id, start: employments.startDate })
      .from(employments)
      .where(inArray(employments.id, late));
    for (const id of late)
      await db().update(employments).set({ startDate: '2027-02-01' }).where(eq(employments.id, id));
    const regular = await k.regularRun('2027-01');
    await k.approveThrough(regular);
    await k.lock(regular);
    await k.pay(regular, '2027-01-28', 'TKI-JAN');
    for (const { id, start } of starts)
      await db().update(employments).set({ startDate: start }).where(eq(employments.id, id));

    // Lead: an incentive for December, approved, on the off-cycle route.
    const staff = (name: string, roleKey: string) =>
      createCompStaff(k.t, { name, roleKey }).then((x) => x.actor());
    const executive = await staff('Hema Executive Demo-Takes', 'hr_executive');
    const checker = await staff('Vikram Checker Demo-Takes', 'payroll');
    const scheme = await as(hr, (s) =>
      createScheme(s, {
        code: 'takesin',
        name: 'Units scheme (invented)',
        kind: 'slab',
        effectiveFrom: '2026-12-01',
        spec: SPEC,
      }),
    );
    const [rule] = await db()
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.entityType, 'rules.version'),
          eq(approvalRequests.status, 'pending'),
        ),
      );
    await as(reviewer, (s) => approveRequest(s, rule!.id, { comment: null }, { now }));
    await as(executive, (s) =>
      enterInput(s, {
        schemeId: scheme.id,
        measure: 'value',
        personId: person('lead'),
        ref: '',
        periodFrom: '2026-12-01',
        periodTo: '2026-12-31',
        occurredOn: '2026-12-15',
        value: '10',
        shares: [],
        evidence: 'Site log',
      }),
    );
    const cycle = await as(admin, (s) =>
      createCycle(s, { schemeId: scheme.id, route: 'off_cycle' }),
    );
    await as(admin, (s) => computeCycleNow(s, cycle.id));
    await as(admin, (s) => sendCycle(s, { cycleId: cycle.id }));
    await as(checker, (s) => verifyCycle(s, { cycleId: cycle.id }));
    await as(reviewer, (s) => approveCycle(s, { cycleId: cycle.id }));

    // Chetan: enrolled in the group insurance, their own share deducted from January.
    const policy = await as(hr, (s) =>
      createPolicy(s, {
        kind: 'health',
        name: 'Group health 2026-27',
        insurer: 'Demo Mutual Insurance',
        policyNumber: 'DM-TK-2627',
        periodFrom: '2026-04-01',
        periodTo: '2027-03-31',
        legalEntityIds: null,
        employmentTypes: null,
        excludesEsi: true,
      }),
    );
    await as(hr, (s) =>
      saveTerms(s, policy.id, {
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
            sumInsured: '30000000',
            premium: '1200000',
            employee: '240000',
          },
        ],
      }),
    );
    await as(hr, (s) => setPolicyStatus(s, policy.id, 'active'));
    await as(hr, (s) =>
      openWindow(s, {
        personId: person('chetan'),
        policyId: policy.id,
        closesOn: '2027-02-28',
        note: 'Invented: enrolling late for the test.',
      }),
    );
    const sent = await as(chetan, (s) =>
      submitEnrolment(s, { policyId: policy.id, dependantIds: [] }),
    );
    await as(hr, (s) => approveRequest(s, sent.approvalRequestId, { comment: null }, { now }));

    // Bala: leaving on 15 January, with an approved settlement.
    const settlement = await k.open('bala', '2027-01-15');
    await k.approveSettlement(settlement);

    runId = (
      await as(k.st.preparer, (s) =>
        createRun(s, {
          payGroupId: k.st.team.payGroupId,
          kind: 'supplementary',
          month: '2027-01',
          label: 'Recorded after January',
          payDate: '2027-01-28',
        }),
      )
    ).id;
    await k.compute(runId);
  }, 1_800_000);

  afterAll(async () => {
    pinAllClocks(null);
    setIncentivesClockOverride(null);
    setBenefitsClockOverride(null);
    await k?.t.drop();
  });

  it('takes all four in by itself, each with what is due to them', async () => {
    const rows = await as(k.st.preparer, (s) => listRunPeople(s, { runId }));
    const four = (['asha', 'lead', 'chetan', 'bala'] as const).map(person);
    expect(rows.map((r) => r.personId).sort()).toEqual([...four].sort());
    expect(rows.map((r) => [r.state, r.resultStatus])).toEqual(four.map(() => ['included', 'ok']));
    const lines = async (personId: string) =>
      (await as(k.st.preparer, (s) => getPersonSheet(s, { runId, personId }))).sections.flatMap(
        (x) => x.lines.map((l) => l.code),
      );
    for (const [key, source] of [
      ['asha', 'src.bonus.'],
      ['lead', 'src.incentives.'],
      ['chetan', 'src.benefits.'],
      ['bala', 'src.settlement.'],
    ] as const)
      expect((await lines(person(key))).some((code) => code.includes(source))).toBe(true);
  }, 900_000);
});
