import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { ConflictError } from '@solarhr/core';
import { sql } from '@solarhr/db/orm';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import {
  approveRun,
  createRun,
  getVariance,
  lockRun,
  markReviewed,
  queueCompute,
  recordPayment,
  registerOpeningPaySource,
  registerPayrollInputSource,
  runPeopleLocked,
  resetOpeningPaySource,
  runChecks,
  runComputeSweep,
  sendForVerification as sendRun,
  verifyRun,
  type ApprovedCover,
  type OpeningMonth,
} from '@solarhr/module-payroll-run';
import type { SettlementResult } from '@solarhr/payroll';
import type { RuleBook } from '@solarhr/rules';
import { minimumWageOf } from './facts';
import {
  approveSettlement,
  getSettlement,
  getSettlementFigures,
  listSettlements,
  sendForVerification,
  settlementWork,
  startSettlement,
  verifySettlement,
} from './index';
import { fingerprintMonths } from './pure/lists';
import {
  addBank,
  as,
  at,
  closeAttendancePeriod,
  creditLeave,
  pinAllClocks,
  seedSettlementsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * A leaver whose leaving month was paid before this product (opening figures): the settlement goes
 * ahead for everything else it owes, the month's salary is not paid again, and the month's run pays
 * the settlement. The figures are stood in for by a source of invented ones.
 */

const gate = await databaseTestGate();

/** What the old system paid Chetan for September. */
const SEPTEMBER: OpeningMonth = {
  month: '2026-09',
  taxableSalary: 99_999_00n,
  tds: 500_00n,
  professionalTax: 200_00n,
  basicSalary: 50_000_00n,
  hraReceived: 20_000_00n,
  gross: 99_999_00n,
  // Under the wage the bonus is counted up to, so that all of it counts.
  bonusWage: 6_000_00n,
  paidDays: '18',
  regime: 'new',
  esiCovered: false,
};
/** What another company paid for October: two days, before the person moved here. */
const ELSEWHERE: OpeningMonth = { ...SEPTEMBER, month: '2026-10', paidDays: '2' };
/** And for August, the month before. */
const AUGUST: OpeningMonth = { ...SEPTEMBER, month: '2026-08', paidDays: '31' };

describe.skipIf(!gate.available)('a settlement of a month brought in (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let st: Story;
  let chetanId: string;
  let balaId: string;
  let brought: string[];
  let settlementId: string;
  /** A user the source refuses, as the real one refuses who may not open brought-in figures. */
  let noOpeningRights: string | null = null;
  const refused = (s: { actor: { userId: string | null } }) => {
    if (noOpeningRights !== null && s.actor.userId === noOpeningRights)
      throw new ConflictError('errors.openingPay.withheld');
  };
  const db = () => t.client.db;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedSettlementsForTest(t);
    await seedPeopleRequests(t.client.db, t.orgId);
    // The product has locked no run yet: September is the first month it could pay.
    st = await startStory(t, { prefix: 'FNB' });
    chetanId = st.team.fx.persons.chetan;
    // Bala stays: their September was paid by the old system too, with their overtime in it.
    balaId = st.team.fx.persons.bala;
    brought = [chetanId, balaId];
    const entity = st.team.fx.entityId;
    const ashaId = st.team.fx.persons.asha;
    const { rows: others } = await db().execute<{ id: string }>(
      sql`select id from legal_entities where org_id = ${t.orgId}::uuid and id <> ${entity}::uuid
          limit 1`,
    );
    const figures: ApprovedCover = {
      id: '00000000-0000-4000-8000-000000000001',
      legalEntityId: entity,
      kind: 'figures',
      months: ['2026-04', '2026-05', '2026-06', '2026-07', AUGUST.month, SEPTEMBER.month],
    };
    const stays: ApprovedCover = { ...figures, id: '00000000-0000-4000-8000-000000000003' };
    const coverOf = (id: string) => (id === chetanId ? figures : id === balaId ? stays : null);
    // Everyone else is stated to have had nothing before September.
    const nothing: ApprovedCover = {
      id: '00000000-0000-4000-8000-000000000002',
      legalEntityId: entity,
      kind: 'no_earlier_pay',
      months: ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08'],
    };
    registerOpeningPaySource({
      coverage: async (_s, query) =>
        new Map(query.personIds.map((id) => [id, [coverOf(id) ?? nothing]] as const)),
      months: async (s, query) => {
        refused(s);
        return new Map(
          query.versionIds
            .filter((id) => id === figures.id || id === stays.id)
            .map((id) => [id, [AUGUST, SEPTEMBER]] as const),
        );
      },
      monthsBetween: async (s, query) => {
        refused(s);
        return [
          ...brought.flatMap((personId) =>
            [AUGUST, SEPTEMBER].map((month) => ({
              personId,
              legalEntityId: entity,
              versionId: coverOf(personId)!.id,
              month,
            })),
          ),
          {
            personId: ashaId,
            legalEntityId: others[0]!.id,
            versionId: '00000000-0000-4000-8000-000000000004',
            month: ELSEWHERE,
          },
        ].filter(
          (x) =>
            (!query.personIds || query.personIds.includes(x.personId)) &&
            (!query.legalEntityId || query.legalEntityId === x.legalEntityId) &&
            query.from.slice(0, 7) <= x.month.month &&
            query.to.slice(0, 7) >= x.month.month,
        );
      },
    });
    // A loan's instalment falls due each month: the old system took September's from the pay.
    registerPayrollInputSource({
      key: 'loans',
      label: 'Loans',
      load: async () =>
        new Map(
          brought.map((id) => [
            id,
            [{ code: 'i1', label: 'Instalment', kind: 'recovery' as const, amount: 5_000_00n }],
          ]),
        ),
    });
    pinAllClocks(at('2026-09-20'));
    await creditLeave(st, chetanId, 'EL', 6000, '2026-09-01', 'brought-in-el');
  }, 900_000);

  afterAll(async () => {
    resetOpeningPaySource();
    pinAllClocks(null);
    await store?.cleanup();
    await t?.drop();
  });

  it('works the settlement out without paying the month’s salary again', async () => {
    const row = await as(st, st.preparer, (s) =>
      startSettlement(
        s,
        {
          personId: chetanId,
          lastWorkingDay: '2026-09-18',
          reason: 'resignation',
          noticeServedDays: 27,
          noticeRequiredDays: 30,
        },
        { now: at('2026-09-20') },
      ),
    );
    settlementId = row.id;
    const view = await as(st, st.preparer, (s) => getSettlement(s, { id: row.id }));
    expect(view.problems).not.toContain('FINAL_MONTH_LOCKED');
    expect(row.resultStatus).toBe('ok');
    const { result, leftOut } = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id: row.id, reason: 'Settlement test check' }),
    );
    // The instalment was not taken, and the settlement says so by name and amount.
    expect(leftOut).toEqual([{ label: 'Instalment', amount: '500000' }]);
    const said = await as(st, st.preparer, (s) => getSettlement(s, { id: row.id }));
    expect(said.warnings).toContain('MONTHLY_DEDUCTIONS_LEFT_OUT');
    const r = result as SettlementResult;
    // No salary of the month: what is paid is what the settlement adds.
    const added = r.items.filter((i) => i.kind === 'earning').reduce((a, i) => a + i.amount, 0n);
    expect(added).toBeGreaterThan(0n);
    expect(r.totals.gross).toBe(added);
    expect(r.items.map((i) => i.code)).toContain('notice_recovery');
    // The month's pay is still part of the year: for tax, and for the bonus.
    const sheet = r.engine.taxSheet!;
    const applied = sheet.regimes.find((x) => x.regime === sheet.regime.applied)!;
    const soFar = applied.lines.find((l) => l.key === 'salary.current.ytd')!.amount as bigint;
    expect(soFar).toBeGreaterThanOrEqual(AUGUST.taxableSalary + SEPTEMBER.taxableSalary);
    // Both months' wages and days count: ₹12,000 at the demo's 8.33 %, to the rupee.
    const counted = r.bonus!.months.map((m) => [m.periodFrom, m.countedWage, m.daysWorked]);
    expect(counted).toEqual([
      ['2026-08-01', 6_000_00n, '31'],
      ['2026-09-01', 6_000_00n, '18'],
    ]);
    expect(r.bonus!.daysWorked).toBe('49');
    expect(r.bonus!.bonus).toBe(1_000_00n);
    expect(r.items.find((i) => i.code === 'bonus')?.amount).toBe(1_000_00n);
  });

  it('is paid by the month’s run, which pays no salary for it either', async () => {
    await as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId }));
    await as(st, st.verifier, (s) => verifySettlement(s, { id: settlementId }));
    // An approver who may not open the brought-in figures: the page says what the approval will
    // find, that nothing changed, not that something did.
    noOpeningRights = st.approver.userId;
    expect(await as(st, st.approver, (s) => getSettlement(s, { id: settlementId }))).toMatchObject({
      stale: [],
      staleUnchecked: false,
    });
    await as(st, st.approver, (s) => approveSettlement(s, { id: settlementId }));
    noOpeningRights = null;
    pinAllClocks(at('2026-09-28'));
    // Overtime Bala worked in September, already inside what the old system paid.
    st.periods.sep = await closeAttendancePeriod(st.t, st.team, {
      from: '2026-08-26',
      to: '2026-09-25',
      overtime: [{ person: 'bala', date: '2026-09-08', out: '19:30' }],
      now: at('2026-09-28'),
    });
    await addBank(
      st,
      'dev',
      7,
      [...st.prefix].reduce((a, c) => a + c.charCodeAt(0), 0),
    );
    const run = await as(st, st.preparer, (s) =>
      createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month: '2026-09' }),
    );
    await as(st, st.preparer, (s) => queueCompute(s, { runId: run.id }, { now: at('2026-09-28') }));
    expect((await runComputeSweep(db(), { now: at('2026-09-28') })).failed).toBe(0);
    const checks = await as(st, st.preparer, (s) => runChecks(s, { runId: run.id }));
    const monthPaid = checks.checks.find((c) => c.key === 'opening_pay_month_paid');
    expect(monthPaid?.items.map((i) => i.personId).toSorted()).toEqual(brought.toSorted());
    await as(st, st.preparer, (s) => sendRun(s, { runId: run.id }));
    const variance = await as(st, st.verifier, (s) => getVariance(s, { runId: run.id }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length)
      await as(st, st.verifier, (s) => markReviewed(s, { runId: run.id, personIds: flagged }));
    await as(st, st.verifier, (s) => verifyRun(s, { runId: run.id }));
    await as(st, st.approver, (s) => approveRun(s, { runId: run.id }));
    // The lock holds the run's figures against the approved settlement: they match.
    await as(st, st.preparer, (s) => lockRun(s, { runId: run.id }));
    const locked = await as(st, st.preparer, (s) => runPeopleLocked(s, { runId: run.id }));
    const row = (id: string) => locked.find((p) => p.personId === id)!;
    // Neither the overtime nor the instalment is paid or taken a second time.
    for (const id of brought)
      expect(row(id).lines.filter((l) => /overtime|src\.loans/.test(l.code))).toEqual([]);
    // The one who stays is paid nothing at all for the month.
    expect(row(balaId).totals.gross).toBe('0');
    await as(st, st.verifier, (s) =>
      recordPayment(
        s,
        { runId: run.id, paidOn: '2026-09-28', bankReference: 'FNF-TEST-002' },
        { now: at('2026-09-28') },
      ),
    );
    const paid = await as(st, st.preparer, (s) =>
      getSettlement(s, { id: settlementId }, { now: at('2026-09-28') }),
    );
    expect(paid.status).toBe('paid');
    expect(paid.noPayRun).toBe(false);
  });

  it('keeps the person’s own month where another company’s part of it was brought in', async () => {
    pinAllClocks(at('2026-10-10'));
    const row = await as(st, st.preparer, (s) =>
      startSettlement(
        s,
        {
          personId: st.team.fx.persons.asha,
          lastWorkingDay: '2026-10-09',
          reason: 'resignation',
          noticeServedDays: 30,
          noticeRequiredDays: 30,
        },
        { now: at('2026-10-10') },
      ),
    );
    expect(row.resultStatus).toBe('ok');
    const { result, leftOut } = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id: row.id, reason: 'Settlement test check' }),
    );
    const r = result as SettlementResult;
    // This company's October is paid here, and the bonus counts its days, not the other's two.
    expect(r.lines.find((l) => l.code === 'earning.basic')!.amount).toBeGreaterThan(0n);
    const october = r.bonus!.months.find((m) => m.periodFrom === '2026-10-01')!;
    expect(Number(october.daysWorked)).toBeGreaterThan(Number(ELSEWHERE.paidDays));
    expect(leftOut).toEqual([]);
  });

  it('says so where no pay run can pay a settlement, and keeps it among the unpaid', async () => {
    pinAllClocks(at('2026-10-10'));
    const row = await as(st, st.preparer, (s) =>
      startSettlement(
        s,
        {
          personId: st.team.fx.persons.bala,
          lastWorkingDay: '2026-10-09',
          reason: 'resignation',
          noticeServedDays: 30,
          noticeRequiredDays: 30,
        },
        { now: at('2026-10-10') },
      ),
    );
    const view = () => as(st, st.preparer, (s) => getSettlement(s, { id: row.id }));
    // The group is set up for October: a run can be made.
    expect((await view()).noPayRun).toBe(false);
    await as(st, st.preparer, (s) => sendForVerification(s, { id: row.id }));
    await as(st, st.verifier, (s) => verifySettlement(s, { id: row.id }));
    const settingsFrom = (from: string) =>
      db().execute(
        sql`update payroll_pay_group_versions set effective_from = ${from}
            where pay_group_id = ${st.team.payGroupId}::uuid`,
      );
    const { rows: had } = await db().execute<{ from: string }>(
      sql`select effective_from::text as "from" from payroll_pay_group_versions
          where pay_group_id = ${st.team.payGroupId}::uuid`,
    );
    // As where the product began after the person's last month: said before approval …
    await settingsFrom('2026-11-01');
    expect((await view()).noPayRun).toBe(true);
    await settingsFrom(had[0]!.from);
    await as(st, st.approver, (s) => approveSettlement(s, { id: row.id }));
    // … and after it.
    await settingsFrom('2026-11-01');
    expect(await view()).toMatchObject({ status: 'approved', noPayRun: true });
    const open = await as(st, st.preparer, (s) => listSettlements(s, { status: 'open' }));
    expect(open.rows.find((r) => r.id === row.id)).toMatchObject({
      status: 'approved',
      paidOn: null,
      noPayRun: true,
    });
    const work = await as(st, st.preparer, (s) => settlementWork(s, { now: at('2026-10-10') }));
    expect(work.pay?.count).toBeGreaterThan(0);
  });
});

describe('statutory bonus on months brought in', () => {
  const month = {
    periodFrom: '2026-09-01',
    state: null,
    minimumWage: null,
  };

  it('says the minimum wage is unknown, never that there is none', () => {
    const warnings: string[] = [];
    // Answered before any rule is read.
    expect(minimumWageOf({} as RuleBook, { ...month, minimumWageUnknown: true }, warnings)).toBe(
      0n,
    );
    expect(warnings).toEqual(['MINIMUM_WAGE_UNKNOWN']);
  });

  it('changes a bonus run’s fingerprint when the figures behind a month are corrected', () => {
    const of = (version: string) =>
      fingerprintMonths([
        { personId: 'a', periodFrom: '2026-09-01', runIds: [], openingVersionIds: [version] },
      ]);
    expect(of('first')).not.toEqual(of('second'));
  });
});
