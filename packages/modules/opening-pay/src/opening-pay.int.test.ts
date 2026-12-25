import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from '@solarhr/db/orm';
import { openingPayRecords } from '@solarhr/db';
import { approveRequest, rejectRequest, withScope, type Actor } from '@solarhr/core';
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
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
  wageHistory,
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
  submitBatch,
  templateRow,
  uploadFigures,
  type TemplateRow,
} from './index';
import { seedOpeningPay } from './seed';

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
    expect(states.filter((x) => x === 'approved')).toHaveLength(3);
    expect(states.filter((x) => x === 'no_earlier_pay')).toHaveLength(3);
    expect(states).not.toContain('missing');
  });
});
