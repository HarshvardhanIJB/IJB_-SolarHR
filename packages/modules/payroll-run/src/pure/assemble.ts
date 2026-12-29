import {
  fromJson,
  toJson,
  type CarryForwardInput,
  type DeductionInput,
  type EmployeeInput,
  type EmployeeResult,
  type OneOffEarning,
  type PayPeriod,
  type PayrollPolicy,
  type PeriodInput,
  type SalaryVersion,
  type StatutorySettings,
  type TaxMonthRecord,
} from '@solarhr/payroll';
import type { Scope } from '@solarhr/rules';
import { SALARY_DAYS_WORKED } from '../constants';
import type { DeclaredTax } from '../declarations';
import { addMonths, halfYearStart, monthOf, monthsBetween } from './calendar';
import { milliToText, textToMilli } from './days';
import { countedOpeningMonths, type OpeningMonth } from './opening';
import type { RunKind } from './states';

/*
 * Input assembly: everything the payroll engine needs for one person, built from facts the service
 * has already loaded (so this file has no database, clock or random code, and the same facts always
 * give the same input). What comes from where:
 *
 *   scope, salary, statutory     compensation (`payrollInputFor`)
 *   employment dates             org / people
 *   time                         period close (payable days of the attendance period the pay group reads)
 *   year to date, history,       this module's own earlier locked runs
 *   carry-forwards, tax months
 *   months paid before the      the registered opening figures (approved), only before the first
 *   product paid them             locked run of that person in that legal entity
 *   tax regime and declarations  the registered yearly declaration, else onboarding's joining one,
 *                                else the tax pack's default regime with nothing declared
 *   one-offs                     approved adjustments and registered input sources
 *   policy                       the payroll policy pack
 */

export type RunMode = 'full' | 'one_off';

/** Loss of pay taken from period close, mapped to the pay periods it belongs to. */
export interface TimeFacts {
  /** Net loss of pay of the attendance period, in thousandths of a day. */
  lopMilli: number;
  /** Working days of the attendance period (for the working-days method), only when it matches the pay month. */
  workingDays: { inPeriodMilli: number; employedMilli: number } | null;
  /** Late loss of pay: days (thousandths) for each earlier pay period it belongs to. */
  lateLop: { payPeriodFrom: string; milli: number }[];
  /** Loss of pay taken back: days (thousandths) for each earlier pay period. */
  reversals: { payPeriodFrom: string; milli: number }[];
}

/** A locked person row of an earlier run of this module. */
export interface EarlierRow {
  /** The run-person row this was read from. */
  rowId: string;
  runId: string;
  /** The legal entity that paid it (opening figures stop at its first locked month). */
  legalEntityId?: string;
  kind: RunKind;
  mode: 'full' | 'one_off' | 'release';
  /** ISO instant the run was locked: orders rows of the same period. */
  lockedAt: string;
  input: PeriodInput;
  result: EmployeeResult;
  /** Reversals this row's run applied, by the pay period they belong to. */
  reversalsApplied: { payPeriodFrom: string; milli: number }[];
}

export interface TaxFacts {
  regime: 'new' | 'old';
  ageBand: 'below_60' | '60_to_79' | '80_plus';
  resident: boolean;
  /** `income_tax.tax_year` label for the pay date, when the pack states one. */
  taxYear: string | null;
  claims: Record<string, bigint>;
  previousEmployers: {
    grossSalary: bigint;
    exemptions: bigint;
    professionalTax: bigint;
    tds: bigint;
  }[];
  /** What only a yearly declaration carries (absent for the joining declaration or none). */
  declared?: Omit<DeclaredTax, 'regime' | 'previousEmployers'>;
}

export interface AssembleArgs {
  mode: RunMode;
  period: PayPeriod;
  employeeId: string;
  joiningDate: string;
  exitDate: string | null;
  scope: Scope;
  /** The salary versions for the period itself. */
  salary: SalaryVersion[];
  /** Every salary version from the earliest earlier period to this period's end (for history selection). */
  salaryRange: SalaryVersion[];
  statutory: StatutorySettings;
  time: TimeFacts | null;
  policy: PayrollPolicy;
  tax: TaxFacts;
  taxYear: { start: string; end: string };
  /** `esi.contribution_period` for this pay date ("1" or "2"), when it could be read. */
  esiPeriodNumber: string | null;
  earlier: readonly EarlierRow[];
  /**
   * Months of this person paid before this product paid them (approved opening figures), per legal
   * entity, each with the contribution period its month falls in. Only those before the run's month
   * and before the first locked run of that entity are counted, so no month counts twice.
   */
  opening?: readonly (OpeningMonth & { legalEntityId: string; esiPeriod: string | null })[];
  /**
   * The run's legal entity. Where the opening figures hold this run's own month for it, that
   * month's salary was paid outside this product and is not paid again.
   */
  legalEntityId?: string;
  /**
   * Tax first year (missing month): the periods (first day, as on the run) of locked regular runs of
   * the pay group the person belonged to for that period, as payroll-run resolves membership. A
   * period among them with no row of the person paid in it is a month known to have paid nothing.
   */
  groupLockedPeriods?: readonly string[];
  /** Months ('YYYY-MM') of the tax year the person was employed in but in no pay group. */
  monthsWithoutPayGroup?: readonly string[];
  /** Carried codes a source says are no longer owed (written off, closed): not taken again. */
  noLongerOwed?: ReadonlySet<string>;
  oneOffEarnings: readonly OneOffEarning[];
  deductions: readonly DeductionInput[];
  /** Off-cycle and one-off-only runs: skip the monthly state levies (policy). */
  skipMonthlyLevies: boolean;
  /**
   * WP-39: a one-off payment to a former employee (`exitDate` before the period). The engine runs in
   * its after-exit mode: no salary, no days, no history or carry-forwards (a recovery still owed is
   * not netted here); the levies follow the `after_exit_payments` pack, not the one-off policy.
   */
  afterExit?: { panOnRecord: boolean } | null;
}

export interface AssemblyNotes {
  /** Pay periods the history covers (each is recomputed by the engine to find arrears). */
  historyPeriods: string[];
  /** The history by reference: the earlier rows and the loss of pay each is recomputed with. */
  historyRefs: { rowId: string; periodFrom: string; lopDays: string }[];
  /** Reversals of loss of pay that were applied to earlier periods. */
  reversalsApplied: { payPeriodFrom: string; milli: number }[];
  /** Late loss of pay or reversals for periods this module never paid (cannot be applied). */
  unplaced: { payPeriodFrom: string; kind: 'late_lop' | 'reversal' }[];
  /** Periods recorded for tax as months of nil pay (the group's run locked without the person). */
  nilTaxPeriods: string[];
  /** Months paid outside this product (opening figures) that this input counts. */
  openingMonths: string[];
  /** The run's own month was brought in: no salary, no monthly levies, only the other items. */
  paidOutside: boolean;
}

const ORDER = (a: EarlierRow, b: EarlierRow) =>
  a.input.period.from < b.input.period.from
    ? -1
    : a.input.period.from > b.input.period.from
      ? 1
      : a.lockedAt < b.lockedAt
        ? -1
        : a.lockedAt > b.lockedAt
          ? 1
          : 0;

const lineAmount = (r: EmployeeResult, code: string): bigint =>
  r.lines.filter((l) => l.code === code).reduce((s, l) => s + l.amount, 0n);

/** Salary versions in force during a period: the one in force at its start and every later one that starts inside it. */
export function salarySlice(
  versions: readonly SalaryVersion[],
  period: { from: string; to: string },
): SalaryVersion[] {
  const sorted = [...versions].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1));
  const atStart = sorted.filter((v) => v.effectiveFrom <= period.from).at(-1);
  const inside = sorted.filter(
    (v) => v.effectiveFrom > period.from && v.effectiveFrom <= period.to,
  );
  return [...(atStart ? [atStart] : []), ...inside];
}

/** The taxable pay of an earlier result: what its tax sheet recorded, else its taxable earning lines. */
function taxableOf(r: EmployeeResult): bigint {
  if (r.taxSheet) return r.taxSheet.monthRecord.taxableSalary;
  return r.lines
    .filter((l) => l.effect === 'earning' && l.taxable === true)
    .reduce((s, l) => s + l.amount, 0n);
}

/**
 * Which earlier periods the engine must recompute to find arrears: the periods that late loss of pay
 * or a reversal names, and the periods whose salary was revised since. From the first of them on,
 * every earlier row is passed, because later rows hold the arrears already paid for it.
 */
export function selectHistory(
  rows: readonly EarlierRow[],
  args: {
    salaryRange: readonly SalaryVersion[];
    named: readonly string[];
    currentFrom: string;
  },
): EarlierRow[] {
  const candidates = rows
    .filter((r) => r.mode === 'full' && r.input.period.from < args.currentFrom)
    .sort(ORDER);
  let first: string | null = null;
  for (const row of candidates) {
    const from = row.input.period.from;
    const revised =
      toJson(salarySlice(args.salaryRange, row.input.period)) !== toJson(row.input.salary);
    if (args.named.includes(from) || revised) {
      first = from;
      break;
    }
  }
  if (first === null) return [];
  return candidates.filter((r) => r.input.period.from >= first!);
}

/** A stored input as history: loss of pay reduced by every reversal applied to its period. */
function asHistory(row: EarlierRow, reversalMilli: number) {
  const { history: _ignored, ...input } = row.input as PeriodInput & { history?: unknown };
  void _ignored;
  const lop = Math.max(0, textToMilli(input.time.lopDays) - reversalMilli);
  const corrected: PeriodInput = {
    ...input,
    time: { ...input.time, lopDays: milliToText(lop) },
  };
  return { input: corrected, result: row.result, pin: row.result.pin };
}

/**
 * The pay sources that ask for something every month, by the start of their line codes: loan and
 * advance instalments and benefit premiums. A month brought in from before this product paid
 * takes none of them; what payroll adds on purpose (an approved adjustment, a settlement's own
 * recovery) is taken as always.
 */
const RECURRING = ['loans', 'benefits'];
export const isRecurringSource = (key: string): boolean => RECURRING.includes(key);
export const isRecurringDeduction = (code: string): boolean =>
  RECURRING.some((key) => code.startsWith(`src.${key}.`));

/**
 * A one-off row (off-cycle, supplementary one-off) pays only what was put on it. Every employed day
 * is loss of pay, but a component paid in full whatever the days (a flat allowance) would still be
 * paid, a second time in the month. So the structure is passed with every paid component prorated:
 * none pays, while the full-month figures (the tax projection, full-month tests) stay as they are.
 */
function payingNothing(version: SalaryVersion): SalaryVersion {
  return {
    ...version,
    components: version.components.map((c) =>
      c.pay ? { ...c, pay: { ...c.pay, prorate: true } } : c,
    ),
  };
}

/**
 * A month's input as a one-off row of it would be: everything put on it, no salary. What a run paid
 * less what this gives is what it paid as salary.
 */
export function withoutSalary(input: EmployeeInput): EmployeeInput {
  const days = String(
    employedDaysIn(input.period, input.employment.joiningDate, input.employment.exitDate ?? null),
  );
  return {
    ...input,
    salary: input.salary.map(payingNothing),
    time: {
      lopDays: days,
      ...(input.time.workingDays ? { workingDays: { inPeriod: days, employed: days } } : {}),
    },
  };
}

/** The one-off that pays salary for days worked: `gather.ts` numbers its lines `adj.<key>.<n>`. */
const DAYS_WORKED = `adj.${SALARY_DAYS_WORKED.key}.`;

export const paysDaysWorked = (input: Pick<EmployeeInput, 'oneOffEarnings'>): boolean =>
  input.oneOffEarnings.some((e) => e.code.startsWith(DAYS_WORKED));

/** A row's input without that one-off: what the row paid less what this gives is what it paid for it. */
export const withoutDaysWorked = (input: EmployeeInput): EmployeeInput => ({
  ...input,
  oneOffEarnings: input.oneOffEarnings.filter((e) => !e.code.startsWith(DAYS_WORKED)),
});

export function assembleInput(args: AssembleArgs): { input: EmployeeInput; notes: AssemblyNotes } {
  const { period } = args;
  const notes: AssemblyNotes = {
    historyPeriods: [],
    historyRefs: [],
    reversalsApplied: [],
    unplaced: [],
    nilTaxPeriods: [],
    openingMonths: [],
    paidOutside: false,
  };
  const earlier = [...args.earlier].filter((r) => r.mode !== 'release').sort(ORDER);

  // Time.
  let lopText: string;
  let workingDays: { inPeriod: string; employed: string } | undefined;
  let lateLop: { periodFrom: string; days: string }[] = [];
  const reversalsNow: { payPeriodFrom: string; milli: number }[] = [];
  const employedDays = employedDaysIn(period, args.joiningDate, args.exitDate);
  const afterExit = args.afterExit ?? null;
  // The months paid before this product paid them: never one the product's own rows hold.
  const firstLocked = new Map<string, string>();
  for (const r of earlier) {
    // Only a month the product paid in full, this tax year: a one-off beside the salary, a row with
    // no result, or a row of an earlier year does not stand for the month's pay.
    if (!r.legalEntityId || r.mode !== 'full' || r.result.status !== 'ok') continue;
    // Nor one that paid no day: it stands for no month's pay, so brought-in figures still count.
    if (r.result.facts.time?.payableDays === '0') continue;
    if (r.input.period.from < args.taxYear.start || r.input.period.from > args.taxYear.end)
      continue;
    const month = monthOf(r.input.period.from);
    const had = firstLocked.get(r.legalEntityId);
    if (had === undefined || month < had) firstLocked.set(r.legalEntityId, month);
  }
  // A month brought in with pay in it was paid by the old system: a leaver's last month is often
  // one. It is computed like a one-off row (no salary), so that its other items can still be paid.
  // Only a month that counts as brought in: one before this product first paid them there.
  const paidOutside =
    !afterExit &&
    (args.opening ?? []).some(
      (m) =>
        m.month === monthOf(period.from) &&
        m.legalEntityId === args.legalEntityId &&
        m.gross > 0n &&
        m.month < (firstLocked.get(m.legalEntityId) ?? '9999-99'),
    );
  const mode: RunMode = paidOutside ? 'one_off' : args.mode;
  notes.paidOutside = paidOutside;
  if (afterExit) {
    lopText = '0';
  } else if (mode === 'one_off') {
    lopText = String(employedDays);
    workingDays = { inPeriod: String(employedDays), employed: String(employedDays) };
  } else {
    let lop = args.time?.lopMilli ?? 0;
    const late = new Map<string, number>();
    for (const l of args.time?.lateLop ?? []) {
      if (l.payPeriodFrom >= period.from) lop += l.milli;
      else late.set(l.payPeriodFrom, (late.get(l.payPeriodFrom) ?? 0) + l.milli);
    }
    for (const r of args.time?.reversals ?? []) {
      if (r.payPeriodFrom >= period.from) lop = Math.max(0, lop - r.milli);
      else reversalsNow.push(r);
    }
    lopText = milliToText(lop);
    if (args.time?.workingDays)
      workingDays = {
        inPeriod: milliToText(args.time.workingDays.inPeriodMilli),
        employed: milliToText(args.time.workingDays.employedMilli),
      };
    lateLop = [...late.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([periodFrom, milli]) => ({ periodFrom, days: milliToText(milli) }));
  }

  // History: the earlier periods whose pay can change. A month brought in that a run computed
  // without salary is not one: its pay was never this product's to revise.
  const revisable = earlier.filter(
    (r) =>
      !(
        r.result.facts.time?.payableDays === '0' &&
        (args.opening ?? []).some(
          (m) =>
            m.month === monthOf(r.input.period.from) &&
            m.legalEntityId === r.legalEntityId &&
            m.gross > 0n,
        )
      ),
  );
  const named = [...lateLop.map((l) => l.periodFrom), ...reversalsNow.map((r) => r.payPeriodFrom)];
  const picked =
    mode === 'one_off'
      ? []
      : selectHistory(revisable, {
          salaryRange: args.salaryRange,
          named,
          currentFrom: period.from,
        });
  const paid = new Set(picked.map((r) => r.input.period.from));
  for (const l of lateLop)
    if (!paid.has(l.periodFrom))
      notes.unplaced.push({ payPeriodFrom: l.periodFrom, kind: 'late_lop' });
  const appliedByPeriod = new Map<string, number>();
  const add = (from: string, milli: number) =>
    appliedByPeriod.set(from, (appliedByPeriod.get(from) ?? 0) + milli);
  for (const r of earlier) for (const x of r.reversalsApplied) add(x.payPeriodFrom, x.milli);
  for (const r of reversalsNow) {
    if (paid.has(r.payPeriodFrom)) {
      add(r.payPeriodFrom, r.milli);
      notes.reversalsApplied.push(r);
    } else notes.unplaced.push({ payPeriodFrom: r.payPeriodFrom, kind: 'reversal' });
  }
  const history = picked.map((r) => asHistory(r, appliedByPeriod.get(r.input.period.from) ?? 0));
  notes.historyPeriods = [...paid].sort();
  notes.historyRefs = picked.map((r, i) => ({
    rowId: r.rowId,
    periodFrom: r.input.period.from,
    lopDays: history[i]!.input.time.lopDays,
  }));

  // Year to date, from this tax year's earlier results (the same period counts: a supplementary run follows its regular run).
  // A payment after exit is taxed in the year it is paid (WP-39): every earlier locked row paid in
  // that tax year counts, whatever its period (a later month's run locked first included, and a
  // period whose month lies in the year before its pay date).
  const afterExitArgs = args.afterExit ?? null;
  const inYear = earlier.filter((r) =>
    afterExitArgs
      ? r.input.period.payDate >= args.taxYear.start && r.input.period.payDate <= args.taxYear.end
      : r.input.period.from >= args.taxYear.start &&
        r.input.period.from <= args.taxYear.end &&
        r.input.period.from <= period.from,
  );
  const opening = countedOpeningMonths(args.opening ?? [], {
    taxYear: args.taxYear,
    // The run's own month counts with the earlier ones where the old system paid it.
    runMonth: paidOutside ? addMonths(monthOf(period.from), 1) : monthOf(period.from),
    firstLocked,
  });
  notes.openingMonths = [...new Set(opening.filter((m) => m.gross > 0n).map((m) => m.month))];
  const openingSum = (of: (m: OpeningMonth) => bigint) => opening.reduce((s, m) => s + of(m), 0n);

  const ytdTaxableSalary =
    inYear.reduce((s, r) => s + taxableOf(r.result), 0n) + openingSum((m) => m.taxableSalary);
  const ytdTds =
    inYear.reduce((s, r) => s + lineAmount(r.result, 'tds'), 0n) + openingSum((m) => m.tds);
  const ytdPt =
    inYear.reduce((s, r) => s + lineAmount(r.result, 'pt.employee'), 0n) +
    openingSum((m) => m.professionalTax);
  const halfFrom = halfYearStart(period.from, args.taxYear.start);
  const ptBasis =
    earlier
      .filter((r) => r.input.period.from >= halfFrom && r.input.period.from <= period.from)
      .reduce((s, r) => s + r.result.totals.gross, 0n) +
    opening.filter((m) => `${m.month}-01` >= halfFrom).reduce((s, m) => s + m.gross, 0n);

  // Tax: earlier months of the tax year, one record per period.
  const byPeriod = new Map<string, TaxMonthRecord>();
  for (const r of inYear) {
    const rec = r.result.taxSheet?.monthRecord;
    if (!rec) continue;
    const had = byPeriod.get(rec.periodFrom);
    byPeriod.set(
      rec.periodFrom,
      had
        ? {
            ...had,
            taxableSalary: had.taxableSalary + rec.taxableSalary,
            professionalTax: had.professionalTax + rec.professionalTax,
            tds: had.tds + rec.tds,
          }
        : rec,
    );
  }
  // The opening months join them, one record per month (two entities in a month of a move add up).
  for (const m of opening) {
    const periodFrom = `${m.month}-01`;
    const had = byPeriod.get(periodFrom);
    byPeriod.set(periodFrom, {
      periodFrom,
      taxableSalary: (had?.taxableSalary ?? 0n) + m.taxableSalary,
      hraReceived: (had?.hraReceived ?? 0n) + m.hraReceived,
      basicSalary: (had?.basicSalary ?? 0n) + m.basicSalary,
      professionalTax: (had?.professionalTax ?? 0n) + m.professionalTax,
      tds: (had?.tds ?? 0n) + m.tds,
      // A month with nothing paid applied no regime of its own.
      regime: had?.regime ?? m.regime ?? args.tax.regime,
    });
  }
  // A period the person's own pay group locked without paying them is known: nil pay. Keyed like
  // the records above (the run's first day); a real record of the period, from any run, wins.
  const real = [...byPeriod.values()].sort((a, b) => (a.periodFrom < b.periodFrom ? -1 : 1));
  for (const p of [...new Set(args.groupLockedPeriods ?? [])].sort()) {
    if (p < args.taxYear.start || p > args.taxYear.end || p >= period.from) continue;
    if (byPeriod.has(p)) continue;
    // No regime of its own: the one applied before it, so the nil month never reads as a change.
    const before = real.filter((r) => r.periodFrom < p).at(-1) ?? real[0];
    byPeriod.set(p, {
      periodFrom: p,
      taxableSalary: 0n,
      hraReceived: 0n,
      basicSalary: 0n,
      professionalTax: 0n,
      tds: 0n,
      regime: before?.regime ?? args.tax.regime,
      nilPay: true,
    });
    notes.nilTaxPeriods.push(p);
  }
  const months = [...byPeriod.values()].sort((a, b) => (a.periodFrom < b.periodFrom ? -1 : 1));

  // ESI: covered earlier in this contribution period.
  const within = (from: string) => {
    const gap = monthsBetween(from, monthOf(period.from));
    return gap >= 0 && gap < 12;
  };
  const coveredEarlier =
    args.esiPeriodNumber !== null &&
    (earlier.some((r) => {
      const esi = r.result.facts.esi;
      if (!esi?.covered || esi.contributionPeriod !== args.esiPeriodNumber) return false;
      return within(monthOf(r.input.period.from));
    }) ||
      (args.opening ?? []).some(
        (m) =>
          m.esiCovered &&
          m.esiPeriod === args.esiPeriodNumber &&
          m.month < monthOf(period.from) &&
          within(m.month),
      ));

  // Carry-forwards: what the latest earlier result left unrecovered.
  const last = earlier.at(-1);
  const carryForwards: CarryForwardInput[] = (afterExit ? [] : (last?.result.carryForwards ?? []))
    .filter((c) => !args.noLongerOwed?.has(c.code))
    .map((c) => ({
      code: c.code,
      amount: c.amount,
      type: c.type,
      reason: c.reason,
      fromPeriod: last!.input.period.from,
    }));

  // The one-off policy skip does not reach a payment after exit: the after-exit pack decides.
  // A month paid outside had its monthly levies taken there.
  const skip = mode === 'one_off' && (args.skipMonthlyLevies || paidOutside) && !afterExit;
  const statutory: StatutorySettings = {
    ...args.statutory,
    professionalTax: {
      ...args.statutory.professionalTax,
      exempt: args.statutory.professionalTax.exempt || skip,
    },
    lwf: {
      applicable: args.statutory.lwf.applicable && !skip,
    },
    esi: { ...args.statutory.esi, coveredEarlierInPeriod: coveredEarlier },
  };

  const declared = args.tax.declared;
  const details = {
    ...(args.tax.taxYear ? { taxYear: args.tax.taxYear } : {}),
    ...(months.length > 0
      ? {
          // A regime payroll reopened is not held to the one applied so far: the engine would
          // refuse the approved change.
          ...(declared?.regimeReopened ? {} : { regimeSoFar: months.at(-1)!.regime }),
          months,
        }
      : {}),
    ...(Object.keys(args.tax.claims).length > 0
      ? {
          claims: Object.fromEntries(
            Object.entries(args.tax.claims).map(([head, amount]) => [
              head,
              declared?.claims[head] ?? { declared: amount },
            ]),
          ),
        }
      : {}),
    ...(declared && declared.rent.length > 0 ? { rent: declared.rent } : {}),
    ...(declared?.selfOccupiedInterest
      ? {
          houseProperty: {
            selfOccupiedInterest: declared.selfOccupiedInterest,
            letOutIncome: 0n,
          },
        }
      : {}),
    ...(declared?.parentsSenior ? { parentsSenior: true } : {}),
    ...(args.tax.previousEmployers.length > 0
      ? { previousEmployers: args.tax.previousEmployers }
      : {}),
    ...((args.monthsWithoutPayGroup?.length ?? 0) > 0
      ? { monthsWithoutPayGroup: [...new Set(args.monthsWithoutPayGroup)].sort() }
      : {}),
  };

  // After exit: the regime of the last month on record in the tax year of the payment (so a leaver is
  // never switched between two payments of one year), else what the caller passed: the joining
  // declaration in the year they joined, else the pack's default. A regime is a choice for one tax
  // year, so none is carried from an earlier one (joining-tax-year fix).
  const lastRegime = months.at(-1)?.regime;
  const regime = afterExit && lastRegime ? lastRegime : args.tax.regime;

  const input: EmployeeInput = {
    employeeId: args.employeeId,
    period,
    scope: args.scope,
    employment: {
      joiningDate: args.joiningDate,
      ...(args.exitDate ? { exitDate: args.exitDate } : {}),
    },
    salary: afterExit ? [] : mode === 'one_off' ? args.salary.map(payingNothing) : args.salary,
    statutory,
    time: {
      lopDays: lopText,
      ...(workingDays ? { workingDays } : {}),
      ...(lateLop.length > 0 ? { lateLop } : {}),
    },
    oneOffEarnings: [...args.oneOffEarnings],
    // A month paid outside had its instalments and premiums taken there.
    deductions: args.deductions.filter((d) => !(paidOutside && isRecurringDeduction(d.code))),
    carryForwards,
    tax: {
      regime,
      ageBand: args.tax.ageBand,
      resident: args.tax.resident,
      ytdTaxableSalary,
      ytdTds,
      ...(Object.keys(details).length > 0 ? { details } : {}),
    },
    ytd: { professionalTax: ytdPt, ptBasisGrossBefore: ptBasis },
    policy: declared?.proofsFromMonth
      ? {
          ...args.policy,
          tax: {
            oneOffMethod: args.policy.tax?.oneOffMethod ?? 'tax_in_month',
            proofsRequiredFromMonth: declared.proofsFromMonth,
          },
        }
      : args.policy,
    history,
    ...(afterExit ? { afterExit: { panOnRecord: afterExit.panOnRecord } } : {}),
  };
  return { input, notes };
}

/** Days of the period the person is employed (both ends inclusive). */
export function employedDaysIn(
  period: { from: string; to: string },
  joining: string,
  exit: string | null,
): number {
  const from = joining > period.from ? joining : period.from;
  const to = exit !== null && exit < period.to ? exit : period.to;
  if (to < from) return 0;
  return dayNumber(to) - dayNumber(from) + 1;
}

function dayNumber(date: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

/**
 * The same person on the same pay for a whole month: full employment in the period (joined on the
 * first, never left), no loss of pay or late loss of pay, no one-offs, deductions, carry-forwards or
 * history. Overtime and holiday work are priced from the ordinary monthly wage this gives, so a part
 * month (a joiner, a leaver, loss of pay) never lowers the rate. Salary versions and scope are kept:
 * when a revision falls inside the month the engine blends the two by days, and that blended monthly
 * wage is the rate; a first version that starts mid-month (the joiner's) counts from the first.
 */
export function fullMonthInput(input: EmployeeInput): EmployeeInput {
  const first = [...input.salary].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1))[0];
  const salary = input.salary.map((v) =>
    v === first && v.effectiveFrom > input.period.from
      ? { ...v, effectiveFrom: input.period.from }
      : v,
  );
  const joiningDate =
    input.employment.joiningDate > input.period.from
      ? input.period.from
      : input.employment.joiningDate;
  return {
    ...input,
    employment: { joiningDate },
    salary,
    time: {
      lopDays: '0',
      ...(input.time.workingDays
        ? {
            workingDays: {
              inPeriod: input.time.workingDays.inPeriod,
              employed: input.time.workingDays.inPeriod,
            },
          }
        : {}),
    },
    oneOffEarnings: [],
    deductions: [],
    carryForwards: [],
    history: [],
  };
}

/** The input as it is stored: the history is kept by reference (the earlier rows are immutable), not copied. */
export function withoutHistory(input: EmployeeInput): Omit<EmployeeInput, 'history'> {
  const { history: _history, ...rest } = input;
  void _history;
  return rest;
}

/** Rebuilds the exact history of an input from the earlier rows and the references stored with it. */
export function rebuildHistory(
  rows: ReadonlyMap<string, EarlierRow>,
  refs: readonly { rowId: string; lopDays: string }[],
): EmployeeInput['history'] {
  return refs.map((ref) => {
    const row = rows.get(ref.rowId);
    if (!row) throw new Error('An earlier row the run used is missing.');
    const { history: _history, ...input } = row.input as PeriodInput & { history?: unknown };
    void _history;
    return {
      input: { ...input, time: { ...input.time, lopDays: ref.lopDays } },
      result: row.result,
      pin: row.result.pin,
    };
  });
}

/** Canonical round trip used to store an input or a result (bigint-safe). */
export const seal = (value: unknown): string => toJson(value);
export const unseal = <T>(text: string): T => fromJson<T>(text);
