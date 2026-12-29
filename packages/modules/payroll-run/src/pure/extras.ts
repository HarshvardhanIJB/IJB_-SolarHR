import {
  compileFormula,
  evaluateFormula,
  formatExplain,
  rational,
  type RuleBook,
  type Scope,
  type FormulaType,
  type InputValue,
} from '@solarhr/rules';
import {
  overtimeDue,
  statutoryOvertimePay,
  type OneOffEarning,
  type PayrollPolicy,
} from '@solarhr/payroll';
import type { StatutoryWorkFigures } from '@solarhr/db';

/*
 * Pricing the time-based extras period close hands over without a price: approved overtime (minutes)
 * and work on holidays (claims). The pay comes from the statutory pack's own formulas, evaluated at
 * the pay date; the wage they are based on is the person's ordinary-rate wage from a first pass of the
 * engine. Every figure here is the pack's: this file only evaluates and records how.
 */

export interface PricedExtra {
  /** The one-off earning passed to the engine. */
  earning: OneOffEarning;
  /** How it was worked out, as the formula steps with their values. */
  explain: string[];
  versionIds: string[];
  /** The overtime line that was paid on the statutory minutes, not the company's count. */
  byStatute?: boolean;
}

interface Evaluated {
  value: bigint;
  steps: string[];
  versionIds: string[];
}

function evaluatePack(
  book: RuleBook,
  scope: Scope,
  date: string,
  packKey: string,
  field: string,
  variables: Record<string, InputValue>,
): Evaluated {
  const resolution = book.resolve(packKey, { date, scope });
  const spec = book.pack(packKey).fields.find((f) => f.name === field);
  if (!spec || spec.kind !== 'formula') throw new Error(`"${packKey}.${field}" is not a formula.`);
  const compiled = compileFormula(
    resolution.formula(field).source,
    book.formulaEnv(spec.variables),
    {
      result: spec.result,
    },
  );
  const session = book.session();
  const out = evaluateFormula(compiled, {
    date,
    variables,
    rules: session.rules({ date, scope }),
  });
  if (out.value.t !== 'money') throw new Error('Expected money.');
  return {
    value: out.value.v,
    steps: formatExplain(out.steps).map((l) => l.replace(/\s+\[[^\]]+\]$/, '')),
    versionIds: [...new Set([...resolution.versionIds, ...out.versionIds])].sort(),
  };
}

function evaluatePolicy(
  book: RuleBook,
  scope: Scope,
  date: string,
  source: string,
  declared: Record<string, FormulaType>,
  variables: Record<string, InputValue>,
): Evaluated {
  const compiled = compileFormula(source, book.formulaEnv(declared), { result: 'money' });
  const out = evaluateFormula(compiled, {
    date,
    variables,
    rules: book.session().rules({ date, scope }),
  });
  if (out.value.t !== 'money') throw new Error('Expected money.');
  return {
    value: out.value.v,
    steps: formatExplain(out.steps).map((l) => l.replace(/\s+\[[^\]]+\]$/, '')),
    versionIds: [...out.versionIds].sort(),
  };
}

export interface ExtrasInput {
  book: RuleBook;
  scope: Scope;
  payDate: string;
  policy: PayrollPolicy;
  /** The person's ordinary-rate wage for the period (from the first engine pass). */
  ordinaryWage: bigint;
  overtimeMinutes: number;
  /** Claims for work on a holiday or weekly off that are paid in money. */
  holidayClaims: number;
  overtimeCategory: string;
  holidayWorkCategory: string;
  /** The statutory figures of someone eligible for overtime, from the close; absent for anyone else. */
  statutory?: StatutoryWorkFigures | null;
  /** The wage the Labour Codes define, which the statutory figure is worked from. */
  codeWage?: bigint;
  /** How many of the holiday-work claims are for days off: weekly offs and public holidays. */
  offDayClaims?: number;
}

const rupees = (paise: bigint) => `${paise / 100n}.${String(paise % 100n).padStart(2, '0')}`;

/** The company's formula (the working-hours pack's) for so many minutes. */
function companyOvertime(input: ExtrasInput, minutes: number): Evaluated | null {
  if (minutes <= 0 || input.ordinaryWage <= 0n) return null;
  return evaluatePack(input.book, input.scope, input.payDate, 'working_hours', 'overtime_pay', {
    ordinary_monthly_wage: input.ordinaryWage,
    overtime_hours: rational(BigInt(minutes), 60n),
  });
}

/** Holiday-work pay for so many claims. */
function holidayWork(input: ExtrasInput, claims: number): Evaluated | null {
  if (claims <= 0 || input.ordinaryWage <= 0n) return null;
  const { book, scope, payDate } = input;
  const divisor = book
    .resolve('working_hours', { date: payDate, scope })
    .count('overtime_day_divisor');
  const daily = evaluatePolicy(
    book,
    scope,
    payDate,
    input.policy.formulas.averageDailyWage,
    { wage: 'money', days: 'number' },
    { wage: input.ordinaryWage, days: divisor },
  );
  const priced = evaluatePack(book, scope, payDate, 'holiday_work', 'extra_pay', {
    daily_wage: daily.value,
    holidays_worked: BigInt(claims),
    substitute_taken: false,
  });
  return {
    value: priced.value,
    steps: [...daily.steps, ...priced.steps],
    versionIds: [...new Set([...daily.versionIds, ...priced.versionIds])].sort(),
  };
}

function statutoryPay(
  input: ExtrasInput,
  figures: StatutoryWorkFigures,
  minutes: number,
  multipleHundredths: number,
): bigint {
  return statutoryOvertimePay(
    {
      wagePaise: input.codeWage ?? 0n,
      multipleHundredths,
      dayDivisor: figures.dayDivisor,
      dailyMinutes: figures.dailyMinutes,
    },
    minutes,
  );
}

/** Of the carried days' holiday pay, what last period's netting of their daily hours left. */
function carriedHoliday(
  input: ExtrasInput,
  figures: StatutoryWorkFigures,
  price: (minutes: number) => bigint,
): bigint {
  const carried = figures.carried;
  if (!carried) return 0n;
  const paid = holidayWork(input, carried.claims)?.value ?? 0n;
  const netted = price(carried.paidDailyMinutes);
  return paid - (netted < paid ? netted : paid);
}

/** The minutes the company's formula is applied to: its own count, or the statutory one if chosen. */
const paidMinutes = (input: ExtrasInput) =>
  input.statutory?.statutoryHours ? input.statutory.minutes : input.overtimeMinutes;

/**
 * The overtime line of someone eligible where the company has made a statutory figure bind: the
 * statutory hours, the statutory floor, or both. The label says which figure won.
 */
function boundOvertime(input: ExtrasInput, figures: StatutoryWorkFigures): PricedExtra | null {
  const company = companyOvertime(input, paidMinutes(input));
  const floor = figures.statutoryFloor && (input.codeWage ?? 0n) > 0n;
  const multiple = Math.max(figures.multipleHundredths, figures.rateMultipleHundredths);
  const holiday = holidayWork(input, input.offDayClaims ?? 0);
  const carriedMinutes = figures.carried?.minutes ?? 0;
  const ownOffDay = figures.offDayMinutes - carriedMinutes;
  const companyPrice = (minutes: number) => companyOvertime(input, minutes)?.value ?? 0n;
  const statutePrice = (minutes: number) => statutoryPay(input, figures, minutes, multiple);
  const due = overtimeDue({
    companyPaise: company?.value ?? 0n,
    companyOffDayPaise: figures.statutoryHours ? companyPrice(ownOffDay) : 0n,
    statutory: floor
      ? { paise: statutePrice(figures.minutes), offDayPaise: statutePrice(ownOffDay) }
      : null,
    offDayHolidayPaise: holiday?.value ?? 0n,
    carried: {
      companyPaise: figures.statutoryHours ? companyPrice(carriedMinutes) : 0n,
      statutoryPaise: floor ? statutePrice(carriedMinutes) : 0n,
      holidayPaise: carriedHoliday(input, figures, floor ? statutePrice : companyPrice),
    },
    weeklyOffMoney: figures.weeklyOffMoney,
  });
  if (due.paise <= 0n) return null;
  return {
    byStatute: figures.statutoryHours || due.basis === 'statutory',
    earning: {
      code: 'ot.overtime',
      labelKey: !floor
        ? 'Overtime (statutory hours)'
        : due.basis === 'company'
          ? 'Overtime (company rate)'
          : `Overtime (statutory, ${figures.basis} basis)`,
      amount: due.paise,
      category: input.overtimeCategory,
      taxable: true,
    },
    explain: [
      ...(company?.steps ?? []),
      ...(floor
        ? [
            `statutory: ${figures.minutes} minutes (${figures.basis} basis) x ${multiple / 100} x ` +
              `wages ${rupees(input.codeWage ?? 0n)} / ${figures.dayDivisor} days / ` +
              `${figures.dailyMinutes} minutes`,
          ]
        : []),
      ...(due.alreadyPaidPaise > 0n
        ? [`of which paid as holiday work: ${rupees(due.alreadyPaidPaise)}`]
        : []),
      `paid: ${rupees(due.paise)} (${due.basis} figure)`,
    ],
    versionIds: [...new Set([...(company?.versionIds ?? []), ...figures.versionIds])].sort(),
  };
}

/** For HR only, never on a payslip: what an eligible person is paid beside what the statute gives. */
export interface OvertimeComparison {
  paidMinutes: number;
  statutoryMinutes: number;
  basis: 'daily' | 'weekly';
  overtimePaise: bigint;
  /** Holiday-work pay for the weekly offs, in full. */
  offDayHolidayPaise: bigint;
  /**
   * How much of it pays for hours the statutory figure counts: never more than the statute gives for
   * the weekly-off minutes, so holiday pay for other hours cannot hide a shortfall.
   */
  coveredPaise: bigint;
  statutoryPaise: bigint;
  /** Statutory less what was paid for those hours; under zero where more was paid. */
  differencePaise: bigint;
  /** The overtime paid came of the statutory minutes: the register shares it by those. */
  paidByStatute: boolean;
}

/**
 * The company pays at least the statutory figure, the person has statutory hours, and there is no
 * wage to work it from: their pay cannot be worked out, and saying nothing would underpay.
 */
export function overtimeWageMissing(input: ExtrasInput): boolean {
  const figures = input.statutory;
  return Boolean(
    figures?.statutoryFloor &&
    !figures.rejected &&
    figures.minutes > 0 &&
    (input.codeWage ?? 0n) <= 0n,
  );
}

/** Whether a run's row has a comparison, should have one, or has nothing to compare. */
export function comparisonStanding(row: {
  eligible: boolean;
  compared: boolean;
  statutoryMinutes: number;
  overtimeMinutes: number;
}): 'compared' | 'not_compared' | null {
  if (row.compared) return 'compared';
  return row.eligible && (row.statutoryMinutes > 0 || row.overtimeMinutes > 0)
    ? 'not_compared'
    : null;
}

/** The comparison for a priced person; null for anyone with no statutory figures or no wage. */
export function compareOvertime(
  input: ExtrasInput,
  priced: readonly PricedExtra[],
): OvertimeComparison | null {
  const figures = input.statutory;
  if (!figures || (input.codeWage ?? 0n) <= 0n) return null;
  const overtimePaise = priced.find((x) => x.earning.code === 'ot.overtime')?.earning.amount ?? 0n;
  const offDayHolidayPaise = holidayWork(input, input.offDayClaims ?? 0)?.value ?? 0n;
  const statutoryPaise = statutoryPay(input, figures, figures.minutes, figures.multipleHundredths);
  const price = (minutes: number) =>
    statutoryPay(input, figures, minutes, figures.multipleHundredths);
  const carriedMinutes = figures.carried?.minutes ?? 0;
  const lesser = (a: bigint, b: bigint) => (a < b ? a : b);
  const coveredPaise =
    lesser(offDayHolidayPaise, price(figures.offDayMinutes - carriedMinutes)) +
    lesser(carriedHoliday(input, figures, price), price(carriedMinutes));
  return {
    paidMinutes: paidMinutes(input),
    statutoryMinutes: figures.minutes,
    basis: figures.basis,
    overtimePaise,
    offDayHolidayPaise,
    coveredPaise,
    statutoryPaise,
    differencePaise: statutoryPaise - overtimePaise - coveredPaise,
    paidByStatute: priced.some((x) => x.byStatute === true),
  };
}

/** Overtime and holiday-work pay for one person, as one-off earnings with how each was worked out. */
export function priceExtras(input: ExtrasInput): PricedExtra[] {
  const out: PricedExtra[] = [];
  const figures = input.statutory;
  const holiday = holidayWork(input, input.holidayClaims);

  if (figures?.rejected) {
    // The month's overtime figures were rejected: no overtime line, by either count.
  } else if (figures && (figures.statutoryFloor || figures.statutoryHours)) {
    const line = boundOvertime(input, figures);
    if (line) out.push(line);
  } else {
    // Nothing statutory binds: exactly the company's formula on the company's count, as for anyone.
    const company = companyOvertime(input, input.overtimeMinutes);
    if (company && company.value > 0n)
      out.push({
        earning: {
          code: 'ot.overtime',
          labelKey: 'Overtime',
          amount: company.value,
          category: input.overtimeCategory,
          taxable: true,
        },
        explain: company.steps,
        versionIds: company.versionIds,
      });
  }
  if (holiday && holiday.value > 0n)
    out.push({
      earning: {
        code: 'ot.holiday_work',
        labelKey: 'Work on a holiday',
        amount: holiday.value,
        category: input.holidayWorkCategory,
        taxable: true,
      },
      explain: holiday.steps,
      versionIds: holiday.versionIds,
    });
  return out;
}

/**
 * One row a person from several runs: the run made last answers. `rows` come in any order; `runIds`
 * in the order the runs were made.
 */
export function latestByRun<R extends { personId: string; runId: string }>(
  rows: readonly R[],
  runIds: readonly string[],
): R[] {
  const at = (row: R) => runIds.indexOf(row.runId);
  return [...new Map([...rows].sort((a, b) => at(a) - at(b)).map((r) => [r.personId, r])).values()];
}
