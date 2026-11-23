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
import type { OneOffEarning, PayrollPolicy } from '@solarhr/payroll';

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
}

/** Overtime and holiday-work pay for one person, as one-off earnings with how each was worked out. */
export function priceExtras(input: ExtrasInput): PricedExtra[] {
  const out: PricedExtra[] = [];
  const { book, scope, payDate } = input;
  if (input.overtimeMinutes > 0 && input.ordinaryWage > 0n) {
    const priced = evaluatePack(book, scope, payDate, 'working_hours', 'overtime_pay', {
      ordinary_monthly_wage: input.ordinaryWage,
      overtime_hours: rational(BigInt(input.overtimeMinutes), 60n),
    });
    if (priced.value > 0n)
      out.push({
        earning: {
          code: 'ot.overtime',
          labelKey: 'Overtime',
          amount: priced.value,
          category: input.overtimeCategory,
          taxable: true,
        },
        explain: priced.steps,
        versionIds: priced.versionIds,
      });
  }
  if (input.holidayClaims > 0 && input.ordinaryWage > 0n) {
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
      holidays_worked: BigInt(input.holidayClaims),
      substitute_taken: false,
    });
    if (priced.value > 0n)
      out.push({
        earning: {
          code: 'ot.holiday_work',
          labelKey: 'Work on a holiday',
          amount: priced.value,
          category: input.holidayWorkCategory,
          taxable: true,
        },
        explain: [...daily.steps, ...priced.steps],
        versionIds: [...new Set([...daily.versionIds, ...priced.versionIds])].sort(),
      });
  }
  return out;
}
