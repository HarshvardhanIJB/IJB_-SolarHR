import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  openingPayBatches,
  openingPayRecords,
  openingPaySettings,
  people,
  auditLog,
} from '@solarhr/db';
import {
  approveRequest,
  rejectRequest,
  systemActor,
  withScope,
  type Actor,
  getFieldCipher,
  setFieldCipher,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { addEmployeeLogin } from '@solarhr/module-period-close/testing';
import {
  approveRun,
  createRun,
  excludePerson,
  getPersonSheet,
  lockRun,
  policyBook,
  previewPersonPay,
  queueCompute,
  registerTaxDeclarationSource,
  resetTaxDeclarationSource,
  runChecks,
  runComputeSweep,
  runPeopleLocked,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
  wageHistory,
  registerOpeningPaySource,
  resetOpeningPaySource,
} from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createCompStaff,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { computeEmployee, salaryTaxCalculator } from '@solarhr/payroll';
import {
  openingPayProgress,
  openingWorkbook,
  overview,
  personRecord,
  recordNoEarlierPay,
  reviewBatch,
  saveReturnFigures,
  saveTolerance,
  submitBatch,
  templateRow,
  uploadFigures,
  type TemplateRow,
} from './index';
import { sealMonths } from './data';
import { withBrought } from './returns';
import { seedOpeningPay } from './seed';
import { SEAL } from './constants';
import { ensureSettlementPacks } from '@solarhr/module-settlements';
import { coverage as readCoverage, monthsOfVersions, openingPaySource } from './source';
import { valueByPay } from '@solarhr/module-leave-pay';
import { determineEsi } from '@solarhr/module-benefits';

/*
 * A company that starts paying through the product in February of the tax year 2026-27, so its pay
 * group begins then. The director
 * (old regime) and the department head (new regime) were paid the same salary from April to January
 * outside it, with ₹5,000 of tax deducted each month, and pay rent all year. With their figures
 * brought in and approved, February's and March's tax is what the year's whole income gives, less
 * what was already deducted, to the paise. Without them the run does not work their tax out. A
 * technician (asha) has figures too and is left out of the February run. The
 * slab arithmetic here is the test's own, so the run's figures are checked and not repeated.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const at = (date: string) => new Date(zonedMs(date, '10:00', TZ));
let clock = at('2027-02-27');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
};

/* The demo pack's figures for 2026-27, in paise, below 60 and resident. */
const L = 10_000_000n; // ₹1,00,000
const half = (n: bigint, d: bigint) => (n + d / 2n) / d;
const roundTen = (x: bigint) => half(x, 1_000n) * 1_000n;
const bands = (income: bigint, table: [bigint | null, bigint][]) => {
  let tax = 0n;
  let from = 0n;
  for (const [upTo, percent] of table) {
    const top = upTo === null || income < upTo ? income : upTo;
    if (top > from) tax += (top - from) * percent;
    if (upTo === null || income <= upTo) break;
    from = upTo;
  }
  return half(tax, 100n);
};
const TABLES: Record<'old' | 'new', [bigint | null, bigint][]> = {
  old: [
    [250n * (L / 100n), 0n],
    [5n * L, 5n],
    [10n * L, 20n],
    [null, 30n],
  ],
  new: [
    [4n * L, 0n],
    [8n * L, 5n],
    [12n * L, 10n],
    [16n * L, 15n],
    [20n * L, 20n],
    [24n * L, 25n],
    [null, 30n],
  ],
};
const STANDARD = { old: 5_000_000n, new: 7_500_000n };
/** Tax for a year on a taxable income above the rebate limits and below any surcharge. */
const taxOn = (taxable: bigint, table: [bigint | null, bigint][]) => {
  const slab = bands(taxable, table);
  return roundTen(slab + half(slab * 4n, 100n));
};
const rupeeUp = (x: bigint) => ((x + 99n) / 100n) * 100n;

const RENT = 3_000_000n;
/** Near each one's real tax, so that no month's catch-up is more than the month's pay. */
const TDS_A_MONTH = { director: 6_000_000n, head: 1_500_000n, asha: 0n } as const;
const MONTHS = [
  '2026-04',
  '2026-05',
  '2026-06',
  '2026-07',
  '2026-08',
  '2026-09',
  '2026-10',
  '2026-11',
  '2026-12',
  '2027-01',
];
const deducted = (key: Brought) => TDS_A_MONTH[key] * BigInt(MONTHS.length);

type Key = 'director' | 'head' | 'lead' | 'asha' | 'bala' | 'chetan' | 'dev';
const REGIME = { director: 'old', head: 'new', asha: 'new' } as const;
/** Who has figures brought in. */
type Brought = 'director' | 'head' | 'asha';

interface Monthly {
  taxable: bigint;
  basic: bigint;
  hra: bigint;
  professionalTax: bigint;
}

describe.skipIf(!gate.available)('opening pay and tax figures (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  let employee: Actor;
  let febRun: string;
  let marRun: string;
  let fileBatch: string;
  const monthly = {} as Record<Brought, Monthly>;
  const febTds = {} as Record<'director' | 'head', bigint>;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const personId = (key: Key) => team.fx.persons[key];
  const code = (key: Key) =>
    `OPN${String(['director', 'head', 'lead', 'asha', 'bala', 'chetan', 'dev'].indexOf(key) + 1).padStart(3, '0')}`;

  const rowsFor = (key: Brought, months: readonly string[]): TemplateRow[] =>
    months.map((month) =>
      templateRow({
        employeeCode: code(key),
        month,
        taxable: monthly[key].taxable,
        basic: monthly[key].basic,
        hra: monthly[key].hra,
        professionalTax: monthly[key].professionalTax,
        taxDeducted: TDS_A_MONTH[key],
        regime: REGIME[key],
      }),
    );

  const upload = async (name: string, rows: TemplateRow[]) =>
    as(preparer, async (s) =>
      uploadFigures(
        s,
        { fileName: name, bytes: await openingWorkbook(s, rows, clock) },
        {
          now: clock,
        },
      ),
    );

  const approve = (requestId: string, actor = verifier) =>
    as(actor, (s) => approveRequest(s, requestId, { comment: null }, { now: clock }));

  const compute = async (runId: string) => {
    await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
    expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
  };

  const missing = async (runId: string): Promise<string[]> =>
    (await as(preparer, (s) => runChecks(s, { runId }))).checks
      .find((c) => c.key === 'opening_pay_missing')
      ?.items.map((i) => i.personName)
      .sort() ?? [];

  /** A login with one more grant than it was seeded with, for one read. */
  const also = (actor: Actor, permission: string): Actor => ({
    ...actor,
    grants: [
      ...actor.grants,
      { permission, scopeType: 'all', scopeRef: null, departmentIds: [], roleKey: 'test' },
    ],
  });
  const teamIds = () => Object.values(team.fx.persons);

  const sheetOf = async (runId: string, key: Brought) => {
    // The line-by-line working is shown to who verifies declarations.
    const sheet = await as(also(preparer, 'tax.declaration.verify'), (s) =>
      getPersonSheet(s, { runId, personId: personId(key) }),
    );
    const tax = sheet.tax!;
    const line = (name: string) =>
      BigInt(
        tax.regimes.find((r) => r.regime === REGIME[key])!.lines.find((l) => l.key === name)
          ?.amount ?? '0',
      );
    return { tax, line, amount: BigInt(tax.tds.amount), issues: sheet.issues.map((i) => i.code) };
  };

  /** The year's tax worked out here from twelve months of the same salary and rent. */
  const yearTax = (key: 'director' | 'head', professionalTax: bigint) => {
    const m = monthly[key];
    const regime = REGIME[key];
    let exempt = 0n;
    if (regime === 'old') {
      const overBasic = 12n * RENT - half(12n * m.basic * 10n, 100n);
      const limbs = [12n * m.hra, overBasic > 0n ? overBasic : 0n, half(12n * m.basic * 50n, 100n)];
      exempt = limbs.reduce((least, x) => (x < least ? x : least));
    }
    const taxable = roundTen(
      12n * m.taxable - exempt - (regime === 'old' ? professionalTax : 0n) - STANDARD[regime],
    );
    return { exempt, taxable, tax: taxOn(taxable, TABLES[regime]) };
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    await seedOpeningPay(db(), t.orgId);
    registerLeaveSeams();
    pin(true);
    // Chetan joins in February, the month of the first run.
    team = await createPayrollTeam(t, { prefix: 'OPN', joinerStart: '2027-02-08' });
    await addTeamKyc(t, team, { prefix: 'OPN' });
    const staff = async (name: string) =>
      (await createCompStaff(t, { name, roleKey: 'payroll' })).actor();
    preparer = await staff('Prema Preparer Demo-Opening');
    verifier = await staff('Vikram Verifier Demo-Opening');
    employee = await addEmployeeLogin(t, {
      name: team.fx.names.bala,
      personId: personId('bala'),
      roleKey: 'employee',
    });
    // Rent for the whole year and the regime of each, as a yearly declaration would give them.
    resetTaxDeclarationSource();
    registerTaxDeclarationSource({
      declarationFor: async (_s, query) => {
        const key = (['director', 'head'] as const).find((k) => personId(k) === query.personId);
        if (!key) return null;
        return {
          regime: REGIME[key],
          regimeReopened: false,
          claims: {},
          rent: [
            {
              from: '2026-04-01',
              to: '2027-03-31',
              monthlyRent: RENT,
              city: 'mumbai',
              verified: true,
            },
          ],
          selfOccupiedInterest: null,
          previousEmployers: [],
          parentsSenior: false,
        };
      },
      coveredPeople: async () => new Set(),
      signatures: async () => new Map(),
    });
    // One month's figures, as the engine pays them: what the outside payroll paid too.
    for (const key of ['director', 'head', 'asha'] as const) {
      const result = await as(preparer, async (s) => {
        const preview = await previewPersonPay(s, {
          payGroupId: team.payGroupId,
          month: '2026-04',
          personId: personId(key),
        });
        return computeEmployee(await policyBook(s), preview.input!, {
          taxCalculator: salaryTaxCalculator,
        });
      });
      const sum = (match: (l: (typeof result.lines)[number]) => boolean) =>
        result.lines.filter(match).reduce((total, l) => total + l.amount, 0n);
      monthly[key] = {
        taxable: sum((l) => l.effect === 'earning' && l.taxable === true),
        basic: sum((l) => l.code === 'earning.basic'),
        hra: sum((l) => l.code === 'earning.hra'),
        professionalTax: sum((l) => l.code === 'pt.employee'),
      };
      expect(monthly[key].hra).toBeGreaterThan(0n);
    }
    // The pay group begins with the product: April to January are months in no pay group.
    await db().execute(
      sql`update payroll_pay_group_versions set effective_from = '2027-02-01'
          where pay_group_id = ${team.payGroupId}::uuid`,
    );
    await closeAttendancePeriod(t, team, {
      from: '2027-01-26',
      to: '2027-02-25',
      now: clock,
    });
    febRun = (
      await as(preparer, (s) =>
        createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2027-02' }),
      )
    ).id;
  }, 600_000);
  afterAll(async () => {
    pin(false);
    resetTaxDeclarationSource();
    await t?.drop();
  });

  it('works out no tax for anyone with earlier months unaccounted for, and names them', async () => {
    await compute(febRun);
    const names = team.fx.names;
    // Everyone but the month's joiner.
    expect(await missing(febRun)).toEqual(
      [names.director, names.head, names.lead, names.asha, names.bala, names.dev].sort(),
    );
    // No result at all is stored for a blocked person: no line and no tax.
    await expect(
      as(preparer, (s) => getPersonSheet(s, { runId: febRun, personId: personId('director') })),
    ).rejects.toThrow('errors.payrollRun.noResult');
    const joiner = await as(preparer, (s) =>
      getPersonSheet(s, { runId: febRun, personId: personId('chetan') }),
    );
    expect(joiner.sections.flatMap((x) => x.lines).length).toBeGreaterThan(0);
    await expect(as(preparer, (s) => sendForVerification(s, { runId: febRun }))).rejects.toThrow();
  });

  it('reports a file row by row and keeps nothing from it', async () => {
    const bad = await upload('wrong.xlsx', [
      ...rowsFor('director', ['2027-02']),
      templateRow({
        employeeCode: code('head'),
        month: '2026-04',
        taxable: 100_000n,
        taxDeducted: 200_000n,
      }),
      templateRow({
        employeeCode: code('lead'),
        month: '2026-06',
        taxable: 100_000n,
        taxDeducted: 0n,
      }),
    ]);
    expect(bad.status).toBe('dry_run_errors');
    const said = bad.errors.map((e) => `${e.row}: ${e.message}`);
    expect(said).toContain('2: Only months before the current month can be brought in.');
    expect(said).toContain('3: Tax deducted is more than the taxable pay.');
    expect(said).toContain(
      '4: April 2026 is missing for this person: give every month they were employed, with zeros where nothing was paid.',
    );
    expect(bad.annotated).not.toBeNull();
    expect(await db().select().from(openingPayRecords)).toEqual([]);
  });

  it('refuses anyone bringing in their own, by name, and keeps nothing of the file', async () => {
    const lead = eq(people.id, personId('lead'));
    const [had] = await db().select({ userId: people.userId }).from(people).where(lead);
    await db().update(people).set({ userId: preparer.userId! }).where(lead);
    try {
      const own = await upload('own.xlsx', [
        templateRow({ employeeCode: code('lead'), month: '2026-04', taxable: 1n, taxDeducted: 0n }),
      ]);
      expect(own.status).toBe('dry_run_errors');
      expect(own.errors.map((e) => e.message).join(' ')).toContain(
        `${team.fx.names.lead}: nobody brings in their own pay.`,
      );
      await expect(
        as(preparer, (s) =>
          recordNoEarlierPay(s, {
            personIds: [personId('lead'), personId('dev')],
            reason: 'Nothing was paid at all.',
          }),
        ),
      ).rejects.toThrow('errors.openingPay.ownStatement');
      expect(await db().select().from(openingPayRecords)).toEqual([]);
    } finally {
      await db().update(people).set({ userId: had!.userId }).where(lead);
    }
  });

  it('changes nothing until a second person approves', async () => {
    const result = await upload('april-to-january.xlsx', [
      ...rowsFor('director', MONTHS),
      ...rowsFor('head', MONTHS),
      ...rowsFor('asha', MONTHS),
    ]);
    expect(result.errors).toEqual([]);
    expect(result).toMatchObject({ status: 'dry_run_clean', rowCount: 30, peopleCount: 3 });
    fileBatch = result.batchId;
    const { approvalRequestId } = await as(preparer, (s) => submitBatch(s, fileBatch));
    await compute(febRun);
    expect(await missing(febRun)).toContain(team.fx.names.director);
    await expect(approve(approvalRequestId, preparer)).rejects.toThrow();

    const review = await as(verifier, (s) => reviewBatch(s, fileBatch));
    expect(review.people.map((p) => p.tds).sort()).toEqual(
      (['director', 'head', 'asha'] as const).map((key) => String(deducted(key))).sort(),
    );
    // By quarter, to hold against the returns: three months each, one in the last.
    const aMonth = TDS_A_MONTH.director + TDS_A_MONTH.head;
    expect(review.quarters.map((q) => [q.quarter, q.tds])).toEqual(
      [3n, 3n, 3n, 1n].map((months, i) => [i + 1, String(months * aMonth)]),
    );
    // The same salary as on record: nothing is pointed out.
    expect(review.totals.flagged).toBe(0);
    // The second person types what the returns say; the first quarter's differs.
    const figures = review.quarters.map((q) => ({
      legalEntityId: q.legalEntityId,
      quarter: q.quarter,
      taxable: q.allTaxable,
      tds: q.quarter === 1 ? '100' : q.allTds,
    }));
    await expect(
      as(preparer, (s) => saveReturnFigures(s, { batchId: fileBatch, figures })),
    ).rejects.toThrow('errors.openingPay.returnsBySecond');
    await as(verifier, (s) => saveReturnFigures(s, { batchId: fileBatch, figures }));
    await approve(approvalRequestId);
    const kept = await as(verifier, (s) => reviewBatch(s, fileBatch));
    expect(kept.quarters.map((q) => q.returnTds)).toEqual(figures.map((f) => f.tds));
    expect(kept.canEnterReturns).toBe(false);
    expect(await missing(febRun)).not.toContain(team.fx.names.director);
  });

  it('accounts for the others with a statement, approved the same way', async () => {
    const made = await as(preparer, (s) =>
      recordNoEarlierPay(s, {
        personIds: (['lead', 'bala', 'dev'] as const).map(personId),
        reason: 'They were on unpaid leave until this month.',
      }),
    );
    expect(await missing(febRun)).toHaveLength(3);
    // A statement never takes the place of approved figures.
    await expect(
      as(preparer, (s) =>
        recordNoEarlierPay(s, {
          personIds: [personId('director')],
          reason: 'Nothing was paid at all.',
        }),
      ),
    ).rejects.toThrow('errors.openingPay.hasFigures');
    await approve(made.approvalRequestId);
    expect(await missing(febRun)).toEqual([]);
    const progress = await as(also(team.hr, 'go_live.checklist.read'), (s) =>
      openingPayProgress(s),
    );
    // Others of the seeded organisation are still missing; nobody of this team is.
    expect(progress.done).toBe(6);
    expect(progress.missing.filter((m) => teamIds().includes(m.personId))).toEqual([]);
  });

  it('taxes February on the whole year less what was deducted, under each regime', async () => {
    // Asha is not paid through the product this month.
    await as(preparer, (s) =>
      excludePerson(s, {
        runId: febRun,
        personId: personId('asha'),
        reason: 'Paid from the next month.',
      }),
    );
    // Worked in March, with February's run still open: that month is not brought in beside it.
    clock = at('2027-03-05');
    const open = await upload('with-open-month.xlsx', rowsFor('head', [...MONTHS, '2027-02']));
    clock = at('2027-02-27');
    expect(open.status).toBe('dry_run_errors');
    expect(open.errors.map((e) => e.message)).toEqual([
      expect.stringContaining('is in the open pay run of'),
    ]);
    await compute(febRun);
    // The months before the group began are no obstacle where their figures are on record.
    const preview = await as(preparer, (s) =>
      previewPersonPay(s, {
        payGroupId: team.payGroupId,
        month: '2027-02',
        personId: personId('director'),
      }),
    );
    expect(preview.input!.tax.details?.monthsWithoutPayGroup).toHaveLength(MONTHS.length);
    for (const key of ['director', 'head'] as const) {
      const sheet = await sheetOf(febRun, key);
      // February is the second month from the end: its professional tax is expected again in March.
      const paid = 10n * monthly[key].professionalTax + 60_000n;
      const allowed = sheet.line('deduction.professional_tax');
      if (REGIME[key] === 'old') expect(allowed).toBeLessThanOrEqual(paid);
      const year = yearTax(key, allowed);
      expect(sheet.tax.regime.applied).toBe(REGIME[key]);
      expect(sheet.line('salary.current.ytd')).toBe(10n * monthly[key].taxable);
      expect(sheet.line('salary.gross')).toBe(12n * monthly[key].taxable);
      if (REGIME[key] === 'old') {
        // The exemption is on the year's twelve months of rent, allowance and basic pay.
        expect(year.exempt).toBeGreaterThan(0n);
        expect(sheet.line('exempt.hra.1')).toBe(year.exempt);
      }
      expect(sheet.line('income.taxable')).toBe(year.taxable);
      expect(sheet.line('tax.annual')).toBe(year.tax);
      expect(year.tax).toBeGreaterThan(deducted(key));
      febTds[key] = rupeeUp((year.tax - deducted(key) + 1n) / 2n);
      // No more than the month's pay: the engine takes no tax that pay cannot bear.
      expect(febTds[key]).toBeLessThan(monthly[key].taxable / 2n);
      expect(sheet.amount).toBe(febTds[key]);
      expect(sheet.issues).not.toContain('TAX_NO_PAY_GROUP');
      expect(sheet.issues).not.toContain('TAX_HISTORY_INCOMPLETE');
    }
    await as(preparer, (s) => sendForVerification(s, { runId: febRun }));
    await as(verifier, (s) => verifyRun(s, { runId: febRun }));
    await as(team.reviewer, (s) => approveRun(s, { runId: febRun }));
    await as(preparer, (s) => lockRun(s, { runId: febRun }));
    // What a payslip says comes from what the run counted, not from the records when it is made.
    const paid = await as(preparer, (s) => runPeopleLocked(s, { runId: febRun }));
    const flag = (key: Key) => paid.find((p) => p.personId === personId(key))!.earlierPayElsewhere;
    expect([flag('director'), flag('head'), flag('bala')]).toEqual([true, true, false]);
  });

  it('takes the rest of the year’s tax in March, to the paise', async () => {
    clock = at('2027-03-27');
    await closeAttendancePeriod(t, team, { from: '2027-02-26', to: '2027-03-25', now: clock });
    marRun = (
      await as(preparer, (s) =>
        createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2027-03' }),
      )
    ).id;
    await compute(marRun);
    // Left out of the locked February run: that month paid nothing, and the months brought in
    // before it still count.
    expect(await missing(marRun)).toEqual([]);
    const left = await sheetOf(marRun, 'asha');
    expect(left.line('salary.gross')).toBe(11n * monthly.asha.taxable);
    expect(left.issues).toContain('TAX_NIL_PAY_MONTH');
    expect(left.issues).not.toContain('TAX_NO_PAY_GROUP');
    for (const key of ['director', 'head'] as const) {
      const sheet = await sheetOf(marRun, key);
      const year = yearTax(key, sheet.line('deduction.professional_tax'));
      expect(sheet.line('salary.gross')).toBe(12n * monthly[key].taxable);
      expect(sheet.line('tax.annual')).toBe(year.tax);
      expect(sheet.amount, key).toBe(year.tax - deducted(key) - febTds[key]);
    }
    // The bonus year sees the months paid outside the product too: ten brought in, February locked.
    const wages = await as(preparer, (s) =>
      wageHistory(s, {
        from: '2026-04-01',
        to: '2027-03-31',
        personIds: [personId('director')],
      }),
    );
    expect(wages.map((w) => w.periodFrom.slice(0, 7))).toEqual([...MONTHS, '2027-02']);
  });

  it('gives the product’s own previews, with no one signed in, what a run would read', async () => {
    // The ESI question of benefits and the valuing of leave preview a month as the system.
    const preview = await as(systemActor(t.orgId), (s) =>
      previewPersonPay(s, {
        payGroupId: team.payGroupId,
        month: '2027-03',
        personId: personId('director'),
      }),
    );
    expect(preview.problems).toEqual([]);
    expect(preview.input!.tax.ytdTds).toBeGreaterThan(0n);
    // Someone with nothing brought in is previewed as before.
    const none = await as(systemActor(t.orgId), (s) =>
      previewPersonPay(s, {
        payGroupId: team.payGroupId,
        month: '2027-03',
        personId: personId('chetan'),
      }),
    );
    expect(none.problems).toEqual([]);
  });

  it('tells a session with no user, or a user without the right, nothing', async () => {
    const [record] = await db()
      .select({ id: openingPayRecords.id })
      .from(openingPayRecords)
      .where(
        and(
          eq(openingPayRecords.personId, personId('director')),
          eq(openingPayRecords.status, 'approved'),
        ),
      );
    // A request that merely has no user set: an ordinary actor, not the system.
    const nobody: Actor = { ...employee, userId: null, grants: [] };
    for (const actor of [nobody, employee]) {
      const marks = await as(actor, (s) =>
        s.tx.execute(
          sql`select * from opening_pay_marks(${t.orgId}::uuid, '2026-27', array[${personId('director')}::uuid])`,
        ),
      );
      const data = await as(actor, (s) =>
        s.tx.execute(
          sql`select * from opening_pay_data(${t.orgId}::uuid, array[${record!.id}::uuid])`,
        ),
      );
      expect([marks.rows, data.rows]).toEqual([[], []]);
    }
  });

  it('never says the marker for a user, and the marker opens no other organisation', async () => {
    const held = await db()
      .select({ id: openingPayRecords.id })
      .from(openingPayRecords)
      .where(
        and(
          eq(openingPayRecords.personId, personId('director')),
          eq(openingPayRecords.status, 'approved'),
        ),
      );
    const versionIds = held.map((r) => r.id);
    // Through the reader itself: were it to say the marker for anyone, these would be answered.
    const through = (actor: Actor) =>
      as(actor, async (s) => {
        const months = await monthsOfVersions(s, { versionIds });
        const covers = await readCoverage(s, {
          personIds: [personId('director')],
          taxYear: { label: '2026-27' },
        });
        return [months.size, covers.size];
      });
    expect(await through(systemActor(t.orgId))).toEqual([1, 1]);
    const nobody: Actor = { ...employee, userId: null, grants: [] };
    for (const actor of [employee, nobody]) expect(await through(actor)).toEqual([0, 0]);

    // The marker said outright: it opens the session's own organisation and no other.
    const marked = (orgId: string) =>
      as(systemActor(orgId), async (s) => {
        await s.tx.execute(sql`select set_config('app.opening_pay_reading', 'system', true)`);
        const marks = await s.tx.execute(
          sql`select * from opening_pay_marks(${t.orgId}::uuid, '2026-27', array[${personId('director')}::uuid])`,
        );
        const data = await s.tx.execute(
          sql`select id from opening_pay_data(${t.orgId}::uuid, array[${versionIds[0]}::uuid])`,
        );
        return [marks.rows.length > 0, data.rows.length > 0];
      });
    expect(await marked(t.orgId)).toEqual([true, true]);
    expect(await marked(randomUUID())).toEqual([false, false]);
  });

  it('gives leave valuing and the ESI question a figure and a yes or no, and nothing else', async () => {
    await ensureSettlementPacks(db(), t.orgId, { withDemoValues: true });
    // Both put their question as the system on the asking user's own transaction, and HR may not
    // read the figures. Each reads them to compute only.
    const ask = () =>
      as(team.hr, async (s) => {
        const day = await valueByPay(s as unknown as Parameters<typeof valueByPay>[0], {
          personId: personId('director'),
          milliDays: 1000,
          date: '2027-03-15',
        });
        const esi = await determineEsi(
          s,
          {
            personId: personId('director'),
            legalEntityId: team.fx.entityId,
            joinedOn: '2024-04-01',
          } as Parameters<typeof determineEsi>[1],
          '2027-03-15',
        );
        // The reading is taken back with the question: the same transaction is told nothing after.
        const after = await s.tx.execute(
          sql`select id from opening_pay_data(${t.orgId}::uuid,
                array(select id from opening_pay_records where person_id = ${personId('director')}::uuid))`,
        );
        return { day, esi, after: after.rows };
      });
    const printed: unknown[] = [];
    const spies = (['log', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args) => void printed.push(args.map(String))),
    );
    const seen = new Set((await db().select({ id: auditLog.id }).from(auditLog)).map((r) => r.id));
    let answered: Awaited<ReturnType<typeof ask>>;
    let without: Awaited<ReturnType<typeof ask>>;
    try {
      answered = await ask();
      resetOpeningPaySource();
      without = await ask();
    } finally {
      registerOpeningPaySource(openingPaySource);
      spies.forEach((spy) => spy.mockRestore());
    }
    // A figure and the rule versions behind it; a yes or no. No marker, no opening amount.
    expect(Object.keys(answered.day).sort()).toEqual(['amount', 'versionIds']);
    expect(answered.esi).toBe(without.esi);
    expect(['covered', 'not_covered']).toContain(answered.esi);
    expect(answered.after).toEqual([]);
    const trail = (await db().select().from(auditLog)).filter((row) => !seen.has(row.id));
    const said = JSON.stringify([answered, trail, printed], (_k, v: unknown) =>
      typeof v === 'bigint' ? String(v) : v,
    );
    expect(trail.map((row) => row.action)).toContain('benefits.esi.check');
    expect(said).not.toMatch(/OPENING_PAY|brought.?in|ytd|paidOutside/i);
    for (const amount of [deducted('director'), monthly.director.taxable])
      expect(said).not.toContain(String(amount));
  });

  it('says nothing of the figures or the marker when a read of them fails', async () => {
    const real = getFieldCipher();
    const paid = String(deducted('director'));
    const ask = () =>
      as(team.hr, async (s) => {
        const failed = await valueByPay(s as unknown as Parameters<typeof valueByPay>[0], {
          personId: personId('director'),
          milliDays: 1000,
          date: '2027-03-15',
        }).then(
          () => null,
          (error: Error) => error,
        );
        const esi = await determineEsi(
          s,
          {
            personId: personId('director'),
            legalEntityId: team.fx.entityId,
            joinedOn: '2024-04-01',
          } as Parameters<typeof determineEsi>[1],
          '2027-03-15',
        );
        // The failed question took its reading back with it, and left the transaction usable.
        const { rows } = await s.tx.execute<{ reading: string | null }>(
          sql`select current_setting('app.opening_pay_reading', true) as reading`,
        );
        return { failed, esi, reading: rows[0]!.reading ?? '' };
      });
    const printed: unknown[] = [];
    const spies = (['log', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args) => void printed.push(args.map(String))),
    );
    const seen = new Set((await db().select({ id: auditLog.id }).from(auditLog)).map((r) => r.id));
    let unreadable: Awaited<ReturnType<typeof ask>>;
    let refused: Awaited<ReturnType<typeof ask>>;
    try {
      // What was sealed opens to something a parser would quote back, figure and all.
      setFieldCipher({
        ...real,
        decrypt: async (envelope, context) => {
          const text = await real.decrypt(envelope, context);
          return context.purpose === SEAL ? `x${paid}${text}` : text;
        },
      });
      unreadable = await ask();
      setFieldCipher(real);
      // The database refuses the read itself.
      await db().execute(
        sql`revoke execute on function opening_pay_data(uuid, uuid[]) from solarhr_app`,
      );
      refused = await ask();
    } finally {
      setFieldCipher(real);
      await db().execute(
        sql`grant execute on function opening_pay_data(uuid, uuid[]) to solarhr_app`,
      );
      spies.forEach((spy) => spy.mockRestore());
    }
    expect(unreadable.failed?.message).toBe('errors.openingPay.unreadable');
    expect(unreadable.failed?.cause).toBeUndefined();
    expect(refused.failed).toBeInstanceOf(Error);
    expect([unreadable.esi, refused.esi]).toEqual(['failed', 'failed']);
    expect([unreadable.reading, refused.reading]).toEqual(['', '']);
    const trail = (await db().select().from(auditLog)).filter((row) => !seen.has(row.id));
    const said = JSON.stringify(
      [
        [unreadable.failed, refused.failed].map((e) => [e?.message, String(e?.cause ?? '')]),
        trail,
        printed,
      ],
      (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v),
    );
    expect(said).not.toContain('app.opening_pay_reading');
    for (const amount of [paid, String(monthly.director.taxable)])
      expect(said).not.toContain(amount);
  });

  it('refuses a month a locked run holds, and replaces earlier months with a new version', async () => {
    const refused = await upload('with-february.xlsx', rowsFor('director', [...MONTHS, '2027-02']));
    expect(refused.status).toBe('dry_run_errors');
    expect(refused.errors.map((e) => e.message)).toEqual([
      'This product has already paid this person for this month or an earlier one (a locked run), so it cannot be brought in.',
    ]);

    monthly.director = { ...monthly.director, professionalTax: 0n };
    const correction = await upload('correction.xlsx', rowsFor('director', MONTHS));
    expect(correction.status).toBe('dry_run_clean');
    const sent = await as(preparer, (s) => submitBatch(s, correction.batchId));
    await approve(sent.approvalRequestId);
    const record = await as(verifier, (s) => personRecord(s, personId('director')));
    expect(record.versions.map((v) => [v.version, v.status, v.inForce])).toEqual([
      [2, 'approved', true],
      [1, 'approved', false],
    ]);
    expect(record.versions[1]!.months[0]!.professionalTax).not.toBe('0');
    // An approved version is never changed or removed, not even by the owner of the database.
    await expect(
      db().execute(
        sql`update opening_pay_records set status = 'rejected' where status = 'approved'`,
      ),
    ).rejects.toThrow();
    await expect(db().delete(openingPayRecords)).rejects.toThrow();
  });

  it('keeps a rejected file out', async () => {
    const result = await upload('rejected.xlsx', rowsFor('head', MONTHS));
    const sent = await as(preparer, (s) => submitBatch(s, result.batchId));
    await as(verifier, (s) =>
      rejectRequest(s, sent.approvalRequestId, { comment: 'Not what was filed.' }, { now: clock }),
    );
    const record = await as(verifier, (s) => personRecord(s, personId('head')));
    expect(record.versions.filter((v) => v.inForce).map((v) => v.version)).toEqual([1]);
  });

  it('drops no approved month unless it is removed with a reason, and shows the change', async () => {
    const kept = MONTHS.slice(0, -1);
    const short = await upload('short.xlsx', rowsFor('asha', kept));
    expect(short.status).toBe('dry_run_errors');
    expect(short.errors.map((e) => e.message)).toEqual([
      'January 2027 was approved before and is not in this file: give it again, or remove it with a reason.',
    ]);
    const removed = await upload('removed.xlsx', [
      ...rowsFor('asha', kept),
      templateRow({
        employeeCode: code('asha'),
        month: '2027-01',
        taxable: 0n,
        taxDeducted: 0n,
        removeReason: 'Entered for the wrong person.',
      }),
    ]);
    expect(removed.errors).toEqual([]);
    expect(removed.warnings.map((e) => e.message).join(' ')).toContain('January 2027 is removed');
    const sent = await as(preparer, (s) => submitBatch(s, removed.batchId));
    const review = await as(verifier, (s) => reviewBatch(s, removed.batchId));
    const changes = review.people[0]!.changes!;
    expect(changes.filter((c) => c.changed)).toEqual([
      expect.objectContaining({
        month: '2027-01',
        after: null,
        reason: 'Entered for the wrong person.',
      }),
    ]);
    expect(changes).toHaveLength(MONTHS.length);
    await as(verifier, (s) =>
      rejectRequest(s, sent.approvalRequestId, { comment: 'Keep January.' }, { now: clock }),
    );
  });

  it('keeps what was typed for a quarter the next approver does not reach', () => {
    const stored = (legalEntityId: string, returnTds: bigint) => ({
      legalEntityId,
      quarter: 1,
      returnTaxable: null,
      returnTds,
      broughtTaxable: 10n,
      broughtTds: 1n,
    });
    const reached = [
      { legalEntityId: 'north', quarter: 1, taxable: 0n, tds: 0n, allTaxable: 20n, allTds: 2n },
    ];
    expect(withBrought([stored('north', 5n), stored('south', 7n)], reached)).toEqual([
      { ...stored('north', 5n), broughtTaxable: 20n, broughtTds: 2n },
      stored('south', 7n),
    ]);
  });

  it('shows figures to payroll alone, in the service and in the database', async () => {
    for (const actor of [team.hr, team.managers.director, employee]) {
      await expect(as(actor, (s) => overview(s))).rejects.toThrow();
      await expect(as(actor, (s) => personRecord(s, personId('director')))).rejects.toThrow();
      await expect(as(actor, (s) => reviewBatch(s, fileBatch))).rejects.toThrow();
      const rows = await as(actor, (s) =>
        s.tx.select({ id: openingPayRecords.id }).from(openingPayRecords),
      );
      expect(rows).toEqual([]);
    }
    const [mine] = await db()
      .select({ id: openingPayRecords.id })
      .from(openingPayRecords)
      .where(eq(openingPayRecords.personId, personId('director')))
      .limit(1);
    // The sealed rows through the run's function: refused to HR, the director and another employee.
    for (const actor of [team.hr, employee]) {
      const sealed = await as(actor, (s) =>
        s.tx.execute(
          sql`select * from opening_pay_data(${t.orgId}::uuid, array[${mine!.id}::uuid])`,
        ),
      );
      expect(sealed.rows).toEqual([]);
    }
    // The administrator holds these permissions without the salary reveal: no figure, no change.
    const admin = await t.actor('admin');
    await expect(as(admin, (s) => personRecord(s, personId('director')))).rejects.toThrow();
    await expect(as(admin, (s) => reviewBatch(s, fileBatch))).rejects.toThrow();
    await expect(
      as(admin, (s) =>
        recordNoEarlierPay(s, { personIds: [personId('dev')], reason: 'Nothing was paid.' }),
      ),
    ).rejects.toThrow('errors.core.accessDenied');
    expect((await as(admin, (s) => overview(s))).canPrepare).toBe(false);
    const view = await as(verifier, (s) => overview(s));
    const states = view.people.filter((p) => teamIds().includes(p.personId)).map((p) => p.state);
    expect(states.filter((x) => x === 'approved')).toHaveLength(2);
    expect(states.filter((x) => x === 'no_earlier_pay')).toHaveLength(3);
    expect(states).not.toContain('missing');
    // Left out of February's locked run before this product ever paid them: still to be confirmed.
    expect(view.people.find((p) => p.personId === personId('asha'))).toMatchObject({
      state: 'confirm',
      confirm: ['2027-02'],
    });
  });

  it('records a month to confirm as not paid, leaving approved figures as they are', async () => {
    // The run being prepared names the month too.
    const checked = async () =>
      (await as(preparer, (s) => runChecks(s, { runId: marRun }))).checks.find(
        (c) => c.key === 'opening_pay_confirm',
      )?.items;
    expect((await checked())?.map((i) => [i.personName, i.detail])).toContainEqual([
      team.fx.names.asha,
      '2027-02',
    ]);
    // One press for two people: a statement for one, and for the one with figures a version that
    // adds the month.
    const made = await as(preparer, (s) =>
      recordNoEarlierPay(s, {
        personIds: [personId('asha'), personId('lead')],
        reason: 'Nothing was paid for February.',
      }),
    );
    expect(made.figures).toBeDefined();
    const added = await as(verifier, (s) => reviewBatch(s, made.figures!.batchId));
    expect(added.people[0]!.changes!.filter((c) => c.changed).map((c) => c.month)).toEqual([
      '2027-02',
    ]);
    await approve(made.approvalRequestId);
    await approve(made.figures!.approvalRequestId);
    const record = await as(verifier, (s) => personRecord(s, personId('asha')));
    const [now, before] = record.versions.filter((v) => v.status === 'approved');
    expect(now!.months.map((m) => m.month)).toEqual([...MONTHS, '2027-02']);
    const amounts = (v: typeof now) =>
      v!.months.slice(0, MONTHS.length).map((m) => [m.taxable, m.tds, m.gross, m.basic, m.hra]);
    expect(amounts(now)).toEqual(amounts(before));
    expect(now!.months.at(-1)).toMatchObject({ taxable: '0', tds: '0', gross: '0' });
    expect(record).toMatchObject({ state: 'approved', confirm: [] });
    expect((await checked()) ?? []).toEqual([]);
  });

  it('keeps the tolerance to payroll in the database as well', async () => {
    await as(verifier, (s) => saveTolerance(s, { percent: 7 }));
    expect(await as(team.hr, (s) => s.tx.select().from(openingPaySettings))).toEqual([]);
    await as(team.hr, (s) => s.tx.update(openingPaySettings).set({ tolerancePercent: 90 }));
    const rows = await db().select().from(openingPaySettings);
    expect(rows.map((r) => r.tolerancePercent)).toEqual([7]);
    await expect(db().delete(openingPaySettings)).rejects.toThrow();
  });

  it('gives a payroll person’s own statement to an administrator, who sees no amount', async () => {
    const lead = eq(people.id, personId('lead'));
    const [had] = await db().select({ userId: people.userId }).from(people).where(lead);
    // A payroll team of two: the one who prepares, and the one it is about.
    const others = sql`role_id in (select id from roles where org_id = ${t.orgId}::uuid and key = 'payroll')
      and user_id not in (${preparer.userId}::uuid, ${verifier.userId}::uuid)`;
    const { rows: kept } = await db().execute<{ id: string; from: string }>(
      sql`select id, effective_from::text as "from" from role_assignments where ${others}`,
    );
    await db().execute(
      sql`update role_assignments set effective_from = '2099-01-01' where ${others}`,
    );
    await db().update(people).set({ userId: verifier.userId! }).where(lead);
    try {
      const made = await as(preparer, (s) =>
        recordNoEarlierPay(s, {
          personIds: [personId('lead')],
          reason: 'Nothing was paid at all.',
        }),
      );
      const waiting = await as(preparer, (s) => reviewBatch(s, made.batchId));
      expect(waiting.fallback).toMatchObject({ blocked: false });
      expect(waiting.fallback!.approvers.length).toBeGreaterThan(0);
      // The one it is about never takes it.
      await expect(approve(made.approvalRequestId, verifier)).rejects.toThrow();
      const admin = await t.actor('admin');
      const seen = await as(admin, (s) => reviewBatch(s, made.batchId));
      expect(seen.statements.map((x) => x.personId)).toEqual([personId('lead')]);
      expect(seen).toMatchObject({ people: [], quarters: [], totals: { taxable: '0', tds: '0' } });
      await approve(made.approvalRequestId, admin);
      const decided = await as(preparer, (s) => reviewBatch(s, made.batchId));
      expect(decided.batch.status).toBe('committed');

      // Figures about the same person: nobody left may approve them.
      const file = await upload(
        'own-figures.xlsx',
        MONTHS.map((month) =>
          templateRow({
            employeeCode: code('lead'),
            month,
            taxable: 1_000_000n,
            taxDeducted: 0n,
          }),
        ),
      );
      expect(file.errors).toEqual([]);
      const sent = await as(preparer, (s) => submitBatch(s, file.batchId));
      const stuck = await as(preparer, (s) => reviewBatch(s, file.batchId));
      expect(stuck.fallback).toMatchObject({ blocked: true });
      await expect(as(admin, (s) => reviewBatch(s, file.batchId))).rejects.toThrow(
        'errors.core.accessDenied',
      );
      await expect(approve(sent.approvalRequestId, admin)).rejects.toThrow(
        'errors.core.accessDenied',
      );
      await as(admin, (s) =>
        rejectRequest(s, sent.approvalRequestId, { comment: 'Cannot be read.' }, { now: clock }),
      );
    } finally {
      for (const row of kept)
        await db().execute(
          sql`update role_assignments set effective_from = ${row.from} where id = ${row.id}::uuid`,
        );
      await db().update(people).set({ userId: had!.userId }).where(lead);
    }
  });

  it('gives a brought-in month the minimum wage a run would read, or says it cannot', async () => {
    // Test data only: the guards that make approved settings final are set aside for it.
    const employmentOf = (key: Key) =>
      sql`(select id from employments where person_id = ${personId(key)}::uuid)`;
    await db().execute(sql`alter table contribution_settings disable trigger user`);
    await db().execute(
      sql`update contribution_settings set min_wage_zone = 'zone_a', min_wage_skill = 'skilled'
          where employment_id in ${employmentOf('director')}`,
    );
    await db().execute(
      sql`update contribution_settings set effective_from = '2027-02-01'
          where employment_id in ${employmentOf('head')}`,
    );
    await db().execute(sql`alter table contribution_settings enable trigger user`);
    const wages = await as(preparer, (s) =>
      wageHistory(s, {
        from: '2026-04-01',
        to: '2026-04-30',
        personIds: [personId('director'), personId('head')],
      }),
    );
    const of = (key: Key) => wages.find((w) => w.personId === personId(key))!;
    expect(of('director').minimumWage).toEqual({ zone: 'zone_a', skill: 'skilled' });
    expect(of('director').state).toBeTruthy();
    expect(of('director').minimumWageUnknown).toBeUndefined();
    expect(of('head').minimumWageUnknown).toBe(true);

    // Someone who left part-way through the month is still read for it, as at their last day.
    const ends = (day: string | null) =>
      db().execute(
        sql`update employments set end_date = ${day} where person_id = ${personId('asha')}::uuid`,
      );
    await db().execute(sql`alter table employments disable trigger user`);
    await ends('2026-04-15');
    try {
      const [left] = await as(preparer, (s) =>
        wageHistory(s, { from: '2026-04-01', to: '2026-04-30', personIds: [personId('asha')] }),
      );
      expect(left!.state).toBeTruthy();
      expect(left!.minimumWageUnknown).toBeUndefined();
    } finally {
      await ends(null);
      await db().execute(sql`alter table employments enable trigger user`);
    }
  });

  it('lets an entity’s bonus preparer read what it paid someone since moved, and none of the rest', async () => {
    const entity = team.fx.entityId;
    const { rows: found } = await db().execute<{ code: string; other: string }>(
      sql`select e.code, (select o.id from legal_entities o
            where o.org_id = e.org_id and o.id <> e.id limit 1) as other
          from legal_entities e where e.id = ${entity}::uuid`,
    );
    const { code: entityCode, other } = found[0]!;
    // The grant settlements gives payroll (this database seeds no settlements module).
    await db().execute(
      sql`insert into role_permissions (org_id, role_id, permission)
          select org_id, id, 'settlements.bonus.prepare' from roles
          where org_id = ${t.orgId}::uuid and key = 'payroll'
          on conflict do nothing`,
    );
    const aPreparer = await (
      await createCompStaff(t, {
        name: 'Esha Entity Demo-Opening',
        roleKey: 'payroll',
        scope: { entity: entityCode },
      })
    ).actor();
    // The director moved to the other entity in June: the first entity paid April and May.
    await db().execute(sql`alter table position_versions disable trigger user`);
    const { rows: seats } = await db().execute<{ id: string }>(
      sql`update position_versions set effective_to = '2026-05-31'
          where effective_to is null and position_id in (select position_id from employments
            where person_id = ${personId('director')}::uuid)
          returning id`,
    );
    await db().execute(
      sql`insert into position_versions
          select (jsonb_populate_record(v, jsonb_build_object('id', gen_random_uuid(),
              'effective_from', '2026-06-01', 'effective_to', null,
              'legal_entity_id', ${other}::uuid))).*
          from position_versions v where v.id = ${seats[0]!.id}::uuid`,
    );
    await db().execute(sql`alter table position_versions enable trigger user`);
    const [aRecord] = await db()
      .select({ id: openingPayRecords.id })
      .from(openingPayRecords)
      .where(
        and(
          eq(openingPayRecords.personId, personId('director')),
          eq(openingPayRecords.versionNo, 2),
        ),
      );
    // What the second entity paid for July, put on record directly.
    const sealed = await as(preparer, (s) =>
      sealMonths(s, [
        {
          month: '2026-07',
          taxableSalary: 1_000n,
          tds: 0n,
          professionalTax: 0n,
          basicSalary: 1_000n,
          hraReceived: 0n,
          gross: 1_000n,
          bonusWage: 1_000n,
          paidDays: '30',
          regime: 'new',
          esiCovered: false,
        },
      ]),
    );
    const [batch] = await db()
      .insert(openingPayBatches)
      .values({
        orgId: t.orgId,
        taxYear: '2026-27',
        taxYearStart: '2026-04-01',
        taxYearEnd: '2027-03-31',
        kind: 'figures',
        status: 'committed',
        createdBy: preparer.userId!,
        approvedBy: verifier.userId!,
      })
      .returning({ id: openingPayBatches.id });
    const [bRecord] = await db()
      .insert(openingPayRecords)
      .values({
        orgId: t.orgId,
        batchId: batch!.id,
        personId: personId('director'),
        legalEntityId: other,
        taxYear: '2026-27',
        kind: 'figures',
        status: 'pending',
        months: ['2026-07'],
        dataEnc: sealed,
        createdBy: preparer.userId!,
      })
      .returning({ id: openingPayRecords.id });
    await db()
      .update(openingPayRecords)
      .set({ status: 'approved', versionNo: 1, approvedBy: verifier.userId!, approvedAt: clock })
      .where(eq(openingPayRecords.id, bRecord!.id));

    // In the database: the first entity's sealed months, and nothing of the second's.
    const data = (id: string) =>
      as(aPreparer, (s) =>
        s.tx.execute(sql`select id from opening_pay_data(${t.orgId}::uuid, array[${id}::uuid])`),
      );
    // The one exception, older than this reach: while an open run of the first entity still holds
    // them, whoever prepares it reads their whole year, because the run works its tax from it.
    expect((await data(bRecord!.id)).rows).toEqual([{ id: bRecord!.id }]);
    await as(preparer, (s) =>
      excludePerson(s, {
        runId: marRun,
        personId: personId('director'),
        reason: 'Moved to the other company.',
      }),
    );
    expect((await data(aRecord!.id)).rows).toEqual([{ id: aRecord!.id }]);
    expect((await data(bRecord!.id)).rows).toEqual([]);
    expect(
      await as(aPreparer, (s) =>
        s.tx.select({ id: openingPayRecords.id }).from(openingPayRecords),
      ).then((rows) => rows.map((r) => r.id)),
    ).not.toContain(bRecord!.id);

    // In the service: asked for the first entity, its months only.
    const ask = { from: '2026-04-01', to: '2027-01-31', personIds: [personId('director')] };
    const mine = await as(aPreparer, (s) => wageHistory(s, { ...ask, legalEntityId: entity }));
    expect(mine.map((m) => m.periodFrom)).toContain('2026-04-01');
    expect([...new Set(mine.flatMap((m) => m.openingVersionIds ?? []))]).toEqual([aRecord!.id]);
    // Asked across entities, it is refused rather than answered with a part.
    await expect(as(aPreparer, (s) => wageHistory(s, ask))).rejects.toThrow(
      'errors.openingPay.withheld',
    );
  });

  it('answers the ESI question from a brought-in month that was covered, as the run does', async () => {
    // Head is paid above the wage ceiling: only cover earlier in the contribution period holds them.
    const ask = () =>
      as(team.hr, (s) =>
        determineEsi(
          s,
          {
            personId: personId('head'),
            legalEntityId: team.fx.entityId,
            joinedOn: '2024-04-01',
          } as Parameters<typeof determineEsi>[1],
          '2027-03-27',
        ),
      );
    const runDeductsEsi = async () => {
      await compute(marRun);
      const sheet = await as(preparer, (s) =>
        getPersonSheet(s, { runId: marRun, personId: personId('head') }),
      );
      return sheet.sections
        .flatMap((x) => x.lines)
        .some((l) => l.code === 'esi.employee' && BigInt(l.amount) > 0n);
    };
    expect([await ask(), await runDeductsEsi()]).toEqual(['not_covered', false]);

    const covered = await upload(
      'head-covered.xlsx',
      rowsFor('head', MONTHS).map((row) => ({ ...row, esiCovered: true })),
    );
    expect(covered.errors).toEqual([]);
    const sent = await as(preparer, (s) => submitBatch(s, covered.batchId));
    await approve(sent.approvalRequestId);

    expect([await ask(), await runDeductsEsi()]).toEqual(['covered', true]);
  });
});
