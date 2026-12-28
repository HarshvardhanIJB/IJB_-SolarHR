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
  /** Statutory overtime of someone eligible for it, from the close; absent or null for anyone else. */
  statutory?: StatutoryWorkFigures | null;
  /** The wage the Labour Codes define, which the statutory figure is worked from. */
  codeWage?: bigint;
  /** How many of the holiday-work claims are for weekly offs. */
  weeklyOffClaims?: number;
}

const rupees = (paise: bigint) => `${paise / 100n}.${String(paise % 100n).padStart(2, '0')}`;

/**
 * The overtime line of someone eligible: the larger of the company's formula and the statutory
 * figure, less what the holiday-work line already pays for the same weekly-off hours where the company
 * pays the larger of the two. The label says which won.
 */
function eligibleOvertime(
  input: ExtrasInput,
  statutory: StatutoryWorkFigures,
  company: Evaluated | null,
  weeklyOffHolidayPaise: bigint,
): PricedExtra | null {
  const rate = {
    wagePaise: input.codeWage ?? 0n,
    multipleHundredths: statutory.multipleHundredths,
    dayDivisor: statutory.dayDivisor,
    dailyMinutes: statutory.dailyMinutes,
  };
  const statutoryPaise = statutoryOvertimePay(rate, statutory.minutes);
  const due = overtimeDue({
    companyPaise: company?.value ?? 0n,
    statutoryPaise,
    offDayPaise: statutoryOvertimePay(rate, statutory.offDayMinutes),
    offDayHolidayPaise: weeklyOffHolidayPaise,
    weeklyOffMoney: statutory.weeklyOffMoney,
  });
  if (due.paise <= 0n) return null;
  return {
    earning: {
      code: 'ot.overtime',
      labelKey:
        due.basis === 'company'
          ? 'Overtime (company rate)'
          : `Overtime (statutory, ${statutory.basis} basis)`,
      amount: due.paise,
      category: input.overtimeCategory,
      taxable: true,
    },
    explain: [
      ...(company?.steps ?? []),
      `statutory: ${statutory.minutes} minutes (${statutory.basis} basis) x ` +
        `${statutory.multipleHundredths / 100} x wages ${rupees(rate.wagePaise)} / ` +
        `${statutory.dayDivisor} days / ${statutory.dailyMinutes} minutes = ${rupees(statutoryPaise)}`,
      ...(due.alreadyPaidPaise > 0n
        ? [`of which paid as holiday work: ${rupees(due.alreadyPaidPaise)}`]
        : []),
      `paid: ${rupees(due.paise)} (${due.basis === 'company' ? 'company' : 'statutory'} figure)`,
    ],
    versionIds: [...new Set([...(company?.versionIds ?? []), ...statutory.versionIds])].sort(),
  };
}

/** Overtime and holiday-work pay for one person, as one-off earnings with how each was worked out. */
export function priceExtras(input: ExtrasInput): PricedExtra[] {
  const out: PricedExtra[] = [];
  const { book, scope, payDate } = input;
  const company =
    input.overtimeMinutes > 0 && input.ordinaryWage > 0n
      ? evaluatePack(book, scope, payDate, 'working_hours', 'overtime_pay', {
          ordinary_monthly_wage: input.ordinaryWage,
          overtime_hours: rational(BigInt(input.overtimeMinutes), 60n),
        })
      : null;
  const holidayPay = (claims: number) => {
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
  };
  const holiday =
    input.holidayClaims > 0 && input.ordinaryWage > 0n ? holidayPay(input.holidayClaims) : null;

  if (input.statutory && (input.codeWage ?? 0n) > 0n) {
    const weeklyOffs = holiday ? (input.weeklyOffClaims ?? 0) : 0;
    const line = eligibleOvertime(
      input,
      input.statutory,
      company,
      weeklyOffs > 0 ? holidayPay(weeklyOffs).value : 0n,
    );
    if (line) out.push(line);
  } else if (company && company.value > 0n) {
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
