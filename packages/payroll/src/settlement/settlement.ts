/**
 * Full and final settlement (PAY-13) for one person: the final period's salary prorated to the last
 * working day (the engine's own proration: the input carries the exit date), leave encashment from
 * the leave balance under company policy, notice pay or the recovery of a notice shortfall,
 * gratuity and pro-rata statutory bonus where eligible, ex-gratia as a separate policy line,
 * recoveries, and every other one-off the caller already put in the input (approved reimbursements
 * and other registered payroll inputs). Statutory deductions and income tax come from the payroll
 * engine on the whole: the settlement items are one-off earnings and recoveries of that same input,
 * with the exempt part of gratuity and leave encashment marked not taxable (`separation_tax`).
 *
 * What cannot be recovered from the final pay (net pay short, or the deduction cap) is carried
 * forward by the engine; here it is the amount recoverable from the person, so the net position
 * may be negative. Pay held in earlier months is added to what is payable, as it stands.
 *
 * The settlement items are what the payroll source gives the payout run (source key `settlement`):
 * computed once here, stored, and replayed unchanged.
 */
import {
  daysInMonth,
  parseDate,
  type BusinessDate,
  type FormulaType,
  type RuleBook,
} from '@solarhr/rules';
import { RuleContext, uniq } from '../context';
import { computeEmployee } from '../employee';
import type { DeductionInput, EmployeeInput, OneOffEarning, PeriodInput } from '../input';
import { computePeriod } from '../period';
import type { EmployeeResult, ExplainBlock, Issue, PayLine } from '../output';
import { salaryTaxCalculator } from '../tax/index';
import { dec } from '../time';
import { computeBonus, type BonusMonth, type BonusOutcome, type ExGratiaPolicy } from './bonus';
import {
  errorText,
  factsBlock,
  moneyValue,
  serviceLength,
  settlementIssue,
  uniqSorted,
  type ServiceLength,
  type SettlementIssue,
} from './common';
import { computeGratuity, type GratuityOutcome } from './gratuity';

export const SETTLEMENT_FORMAT = 'solarhr.settlement/1' as const;
/** The payroll input source key the settlement items travel under (line codes `src.settlement.*`). */
export const SETTLEMENT_SOURCE_KEY = 'settlement';
export const SEPARATION_TAX_PACK = 'separation_tax';

export const SEPARATION_REASONS = [
  'resignation',
  'termination',
  'retrenchment',
  'dismissal',
  'retirement',
  'end_of_contract',
  'death',
  'disablement',
  // Services ended for abandonment: the person stopped coming and served no notice.
  'abandonment',
] as const;
export type SeparationReason = (typeof SEPARATION_REASONS)[number];

/** Reasons on which the employer ended the employment (notice pay is owed for a shortfall). */
export const EMPLOYER_ENDED: readonly SeparationReason[] = ['termination', 'retrenchment'];

/** Company policy for settlements (read from the `settlement_policy` pack by the module). */
export interface SettlementPolicy {
  /** money ← days (number), basic_da (money), gross (money), month_days (number). */
  readonly encashmentFormula: string;
  /** money ← days (number), basic_da (money), gross (money), month_days (number). */
  readonly noticeFormula: string;
  /** Recover the unserved notice from a person who resigns. */
  readonly recoverNoticeShortfall: boolean;
  /** Pay the unserved notice when the employer ends the employment without full notice. */
  readonly payNoticeShortfall: boolean;
  /**
   * Recover the unserved notice from a person whose services are ended for abandonment; left out,
   * as for a resignation.
   */
  readonly recoverNoticeOnAbandonment?: boolean | undefined;
  /** Pay no gratuity to a person whose services end for abandonment (the company's answer). */
  readonly forfeitGratuityOnAbandonment?: boolean | undefined;
  /** Priority type of the notice recovery (ranked by the payroll policy's recovery order). */
  readonly noticeRecoveryType: string;
  /** Rate for the pro-rata bonus in a settlement, percent (the pack clamps it). */
  readonly bonusRatePercent: string;
  readonly exGratia: ExGratiaPolicy | null;
  /** `wages_definition.bases` category of each kind of payment. */
  readonly categories: {
    readonly encashment: string;
    readonly noticePay: string;
    readonly gratuity: string;
    readonly bonus: string;
    readonly exGratia: string;
  };
}

export interface SettlementLeave {
  /** Leave type code. */
  readonly code: string;
  readonly label: string;
  /** Balance on the last working day, days ("12.5"). */
  readonly balanceDays: string;
  readonly encashable: boolean;
  /** Most days encashed (null = no cap). */
  readonly capDays: string | null;
}

export interface SettlementRecovery {
  /** Lowercase letters, digits and `_`. */
  readonly code: string;
  readonly label: string;
  readonly amount: bigint;
  /** Priority type (`loan`, `advance`, `asset`, `other`, …). */
  readonly type: string;
}

export interface EarlierBonus {
  /** Accounting year, e.g. "2026-27". */
  readonly year: string;
  readonly bonus: bigint;
  readonly exGratia: bigint;
  /** Rate applied in that run, percent. */
  readonly rate: string;
  readonly exGratiaCategory: string;
}

export interface HeldSalary {
  /** First day of the pay month that was held. */
  readonly periodFrom: BusinessDate;
  /** The held net pay, as computed then. */
  readonly net: bigint;
}

export interface SettlementInput {
  /** The final period's input as the payroll run builds it, without settlement items. */
  readonly base: EmployeeInput;
  /**
   * First day of continuous service (date of joining). Defaults to the employment's joining date in
   * `base`; give it when the employment row starts later (a seat transfer keeps the service).
   */
  readonly serviceFrom?: BusinessDate | undefined;
  readonly reason: SeparationReason;
  readonly lastWorkingDay: BusinessDate;
  readonly isFixedTerm: boolean;
  readonly notice: { readonly requiredDays: number; readonly servedDays: number };
  readonly leave: readonly SettlementLeave[];
  /** Earlier months of the bonus accounting year (this period is added); null = no bonus due. */
  readonly bonusMonths: readonly BonusMonth[] | null;
  /**
   * The final period's bonus wage and days worked where the month was already paid outside this
   * calculation, so that the base pays nothing for it: used for the bonus in place of the base's
   * own. Paise, not negative; days from 0 to the days of the month, at most three decimals.
   */
  readonly finalMonthPaid?: { readonly bonusWage: bigint; readonly daysWorked: string } | undefined;
  /** Gratuity already settled for this service (e.g. paid earlier): skip it. */
  readonly gratuityPaid?: boolean;
  /**
   * Bonus of an earlier accounting year from an approved bonus run that has not reached the person
   * (they left before its pay month): paid here, as computed and approved in that run.
   */
  readonly earlierBonus?: readonly EarlierBonus[];
  readonly heldSalary: readonly HeldSalary[];
  /**
   * Months before the leaving one that a locked run left the person out of although they worked days
   * in them, and that nothing has paid: each month's input, the days not worked already loss of pay.
   * Their salary is paid here, a line for each month and wage category.
   */
  readonly leftOutMonths?:
    readonly { readonly input: PeriodInput; readonly minimumWageMonthly: bigint }[] | undefined;
  readonly recoveries: readonly SettlementRecovery[];
  readonly policy: SettlementPolicy;
  /**
   * Pay already given for the leaving month (and any later one) by locked runs, after a person who
   * stopped coming was paid for the days worked. The settlement then comes to the same total as if
   * those runs had not been: what was paid beyond that is recovered.
   */
  readonly paidByRuns?:
    | {
        /** Net paid by those runs, paise. */
        readonly net: bigint;
        /**
         * The leaving month as the engine would have computed it with the employment ended. Given
         * only when the leaving month itself was paid; `base` is then that month's one-off input,
         * which pays no salary again.
         */
        readonly asEnded?: EmployeeInput | undefined;
      }
    | undefined;
}

export type SettlementGroup =
  | 'encashment'
  | 'notice'
  | 'gratuity'
  | 'bonus'
  | 'ex_gratia'
  | 'recovery'
  | 'balance'
  /** Days worked in an earlier month a run left the person out of. */
  | 'left_out';

/** One payment or recovery the settlement adds to the final period (a payroll input item). */
export interface SettlementItem {
  /** Item code (the run line is `src.settlement.<code>`). */
  readonly code: string;
  readonly group: SettlementGroup;
  /** Translation key and its parameters. */
  readonly label: string;
  readonly labelParams?: Readonly<Record<string, string>>;
  readonly kind: 'earning' | 'recovery';
  readonly amount: bigint;
  readonly category?: string;
  readonly taxable?: boolean;
  readonly recoveryType?: string;
  readonly explain: readonly ExplainBlock[];
  readonly versionIds: readonly string[];
}

export interface EncashmentOutcome {
  readonly code: string;
  readonly label: string;
  readonly balanceDays: string;
  readonly days: string;
  readonly amount: bigint;
}

export interface NoticeOutcome {
  readonly requiredDays: number;
  readonly servedDays: number;
  readonly shortfallDays: number;
  readonly treatment: 'none' | 'pay' | 'recover';
  readonly amount: bigint;
}

export interface SettlementTotals {
  /** Engine gross of the final period, settlement items included. */
  readonly gross: bigint;
  readonly deductions: bigint;
  /** Net paid by the payout run for the final period. */
  readonly paidNow: bigint;
  readonly heldSalary: bigint;
  /** paidNow + heldSalary. */
  readonly payable: bigint;
  /** Carried forward by the engine: due from the person. */
  readonly recoverable: bigint;
  /** payable − recoverable: negative when the person owes the company. */
  readonly net: bigint;
  readonly employerContributions: bigint;
}

export interface SettlementResult {
  readonly format: typeof SETTLEMENT_FORMAT;
  readonly status: 'ok' | 'blocked';
  readonly lastWorkingDay: BusinessDate;
  readonly reason: SeparationReason;
  readonly service: ServiceLength;
  readonly items: readonly SettlementItem[];
  /** The engine's result for the final period with the items (what the payout run must match). */
  readonly engine: EmployeeResult;
  /** Engine lines, settlement items carrying their own explanation first. */
  readonly lines: readonly PayLine[];
  readonly heldSalary: readonly HeldSalary[];
  readonly encashment: readonly EncashmentOutcome[];
  readonly notice: NoticeOutcome;
  readonly gratuity: GratuityOutcome | null;
  readonly bonus: BonusOutcome | null;
  /** Full-month figures the daily rates came from. */
  readonly rates: {
    readonly basicDa: bigint;
    readonly gross: bigint;
    readonly gratuityWage: bigint;
  };
  readonly totals: SettlementTotals;
  readonly issues: readonly SettlementIssue[];
  readonly versionIds: readonly string[];
}

const RATE_VARS: Readonly<Record<string, FormulaType>> = {
  days: 'number',
  basic_da: 'money',
  gross: 'money',
  month_days: 'number',
};

const codeOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'x';

/** The final period as a full month on the same pay: where the daily rates and last wage come from. */
export function fullMonthOf(input: EmployeeInput): EmployeeInput {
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

function minDays(a: string, b: string | null): string {
  if (b === null) return a;
  const x = dec(a);
  const y = dec(b);
  return x.n * y.d <= y.n * x.d ? a : b;
}

const positive = (text: string) => dec(text).n > 0n;

interface Split {
  readonly exempt: bigint;
  readonly explain: readonly ExplainBlock[];
  readonly versionIds: readonly string[];
}

/**
 * Splits a payment into exempt and taxable parts. Each part is its own item (`_x` not taxable,
 * `_t` taxable); a nil part is left out.
 */
function splitItems(
  base: Omit<SettlementItem, 'code' | 'amount' | 'taxable' | 'labelParams'> & {
    code: string;
    labelParams?: Readonly<Record<string, string>>;
  },
  amount: bigint,
  split: Split,
): SettlementItem[] {
  const exempt = split.exempt > amount ? amount : split.exempt < 0n ? 0n : split.exempt;
  const out: SettlementItem[] = [];
  const explain = [...base.explain, ...split.explain];
  const versionIds = uniq([...base.versionIds, ...split.versionIds]);
  if (exempt > 0n)
    out.push({
      ...base,
      code: `${base.code}_x`,
      amount: exempt,
      taxable: false,
      labelParams: { ...base.labelParams, part: 'exempt' },
      explain,
      versionIds,
    });
  if (amount - exempt > 0n)
    out.push({
      ...base,
      code: `${base.code}_t`,
      amount: amount - exempt,
      taxable: true,
      labelParams: { ...base.labelParams, part: exempt > 0n ? 'taxable' : 'all' },
      explain,
      versionIds,
    });
  return out;
}

export function computeSettlement(book: RuleBook, raw: SettlementInput): SettlementResult {
  const { paidByRuns, ...plain } = raw;
  if (!paidByRuns) return settle(book, plain);
  // What the whole settlement would have come to with the leaving month unpaid. A claim, an award or
  // a recovery still waiting for the person is in it as it is in the one-off run that pays it.
  const ended = paidByRuns.asEnded;
  const whole = settle(book, {
    ...plain,
    base: ended
      ? {
          ...ended,
          oneOffEarnings: [...ended.oneOffEarnings, ...plain.base.oneOffEarnings],
          deductions: [...ended.deductions, ...plain.base.deductions],
        }
      : plain.base,
  });
  const paidWith = (balance: bigint) =>
    settle(book, plain, { bonusFrom: paidByRuns.asEnded, balance });
  const items = paidWith(0n);
  let balance = paidByRuns.net + items.totals.net - whole.totals.net;
  let result = paidWith(balance);
  // An amount paid can move a statutory wage by a little (the wage code's add-back), so settle again
  // until the total is exactly what it would have been.
  for (let i = 0; i < 6 && result.totals.net + paidByRuns.net !== whole.totals.net; i += 1) {
    balance += result.totals.net + paidByRuns.net - whole.totals.net;
    result = paidWith(balance);
  }
  if (result.totals.net + paidByRuns.net === whole.totals.net) return result;
  // Never a figure that does not add up: the difference is named and the settlement does not go on.
  return {
    ...result,
    status: 'blocked',
    issues: [
      ...result.issues,
      settlementIssue('PAID_MONTH_UNBALANCED', 'blocking', {
        amount: String(whole.totals.net - paidByRuns.net - result.totals.net),
      }),
    ],
  };
}

function settle(
  book: RuleBook,
  raw: SettlementInput,
  options: {
    /** The month the bonus of the final period is worked on, when `base` pays no salary. */
    bonusFrom?: EmployeeInput | undefined;
    /** Paid beyond what is due (recovered), or less than it (paid), paise. */
    balance?: bigint | undefined;
  } = {},
): SettlementResult {
  const issues: SettlementIssue[] = [];
  const versionIds: string[] = [];
  const lwd = raw.lastWorkingDay;
  const base: EmployeeInput = {
    ...raw.base,
    employment: { ...raw.base.employment, exitDate: lwd },
  };
  const scope = base.scope;
  const ctx = new RuleContext(book, book, scope);
  const serviceFrom = raw.serviceFrom ?? base.employment.joiningDate;
  const service = serviceLength(serviceFrom, lwd);
  const policy = raw.policy;

  // Full month on the same pay: daily rates, the last wage, the gratuity wage.
  const full = computeEmployee(book, fullMonthOf(base), { taxCalculator: salaryTaxCalculator });
  const bases = full.facts.wageBases ?? {};
  const basicDa = bases['basic_da'] ?? 0n;
  const fullGross = full.totals.gross;
  const gratuityWage = bases['gratuity_wage'] ?? 0n;
  if (full.status !== 'ok' || bases['gratuity_wage'] === undefined)
    issues.push(settlementIssue('NO_WAGE_BASE', 'blocking', { stage: 'full_month' }));
  const { year, month } = parseDate(lwd);
  const monthDays = daysInMonth(year, month);
  const ratesBlock = factsBlock('settlement.explain.rates', [
    ['basic_da', basicDa],
    ['gross', fullGross],
    ['month_days', String(monthDays)],
  ]);

  const rated = (formula: string, days: string, title: string) => {
    const out = ctx.policyFormula(formula, RATE_VARS, 'money', lwd, {
      days,
      basic_da: basicDa,
      gross: fullGross,
      month_days: monthDays,
    });
    return {
      amount: moneyValue(out.value),
      explain: [ratesBlock, { title, steps: out.steps }] as ExplainBlock[],
      versionIds: out.versionIds,
    };
  };

  // The separation tax rules at the last working day (exemptions, heirs).
  let heirsExempt = false;
  let taxRulesOk = true;
  try {
    const r = ctx.resolve(SEPARATION_TAX_PACK, lwd);
    heirsExempt = raw.reason === 'death' && r.boolean('heirs_payments_exempt');
    versionIds.push(...r.versionIds);
  } catch (error) {
    taxRulesOk = false;
    issues.push(
      settlementIssue('RULE_MISSING', 'blocking', {
        pack: SEPARATION_TAX_PACK,
        message: errorText(error),
      }),
    );
  }
  const heirsSplit = (amount: bigint): Split => ({
    exempt: amount,
    explain: [
      factsBlock('settlement.explain.heirs', [['paid_to_legal_heirs', true]], {
        pack: SEPARATION_TAX_PACK,
      }),
    ],
    versionIds: [],
  });

  const items: SettlementItem[] = [];

  // ---- leave encashment
  const encashment: EncashmentOutcome[] = [];
  let encashedTotal = 0n;
  let encashedDays = dec('0');
  const encashmentItems: { base: Omit<SettlementItem, 'amount' | 'taxable'>; amount: bigint }[] =
    [];
  for (const leave of raw.leave) {
    if (!leave.encashable || !positive(leave.balanceDays)) {
      encashment.push({
        code: leave.code,
        label: leave.label,
        balanceDays: leave.balanceDays,
        days: '0',
        amount: 0n,
      });
      continue;
    }
    const days = minDays(leave.balanceDays, leave.capDays);
    try {
      const out = rated(policy.encashmentFormula, days, 'policy:settlement_policy.encashment');
      versionIds.push(...out.versionIds);
      encashment.push({
        code: leave.code,
        label: leave.label,
        balanceDays: leave.balanceDays,
        days,
        amount: out.amount,
      });
      if (out.amount <= 0n) continue;
      encashedTotal += out.amount;
      const d = dec(days);
      encashedDays = { n: encashedDays.n * d.d + d.n * encashedDays.d, d: encashedDays.d * d.d };
      encashmentItems.push({
        amount: out.amount,
        base: {
          code: `encash_${codeOf(leave.code)}`,
          group: 'encashment',
          label: 'settlement.item.encashment',
          labelParams: { leave: leave.label, days },
          kind: 'earning',
          category: policy.categories.encashment,
          explain: [
            factsBlock('settlement.explain.leave', [
              ['leave_type', leave.label],
              ['balance_days', leave.balanceDays],
              ['cap_days', leave.capDays ?? '—'],
              ['days_encashed', days],
            ]),
            ...out.explain,
          ],
          versionIds: out.versionIds,
        },
      });
    } catch (error) {
      issues.push(
        settlementIssue('POLICY_FORMULA_INVALID', 'blocking', {
          field: 'encashment',
          message: errorText(error),
        }),
      );
    }
  }
  if (encashedTotal > 0n && taxRulesOk) {
    // The exemption is one test on the whole amount; it is shared over the leave types in order.
    let exemptLeft = 0n;
    let split: Split = { exempt: 0n, explain: [], versionIds: [] };
    if (heirsExempt) {
      exemptLeft = encashedTotal;
      split = heirsSplit(encashedTotal);
    } else {
      try {
        const out = ctx.components(SEPARATION_TAX_PACK, 'leave_encashment_exemption', lwd, {
          encashment_paid: encashedTotal,
          average_monthly_salary: basicDa,
          days_encashed: encashedDays,
          completed_years: service.completedYears,
        });
        exemptLeft = moneyValue(out.values.get('exempt'));
        split = {
          exempt: exemptLeft,
          explain: out.explain.map((e) => ({
            title: `components:${SEPARATION_TAX_PACK}.leave_encashment_exemption`,
            params: { component: e.name },
            steps: e.steps,
          })),
          versionIds: out.versionIds,
        };
        versionIds.push(...out.versionIds);
      } catch (error) {
        issues.push(
          settlementIssue('RULE_EVALUATION_FAILED', 'blocking', {
            pack: SEPARATION_TAX_PACK,
            message: errorText(error),
          }),
        );
      }
    }
    for (const e of encashmentItems) {
      const take = exemptLeft < e.amount ? exemptLeft : e.amount;
      exemptLeft -= take;
      items.push(...splitItems(e.base, e.amount, { ...split, exempt: take }));
    }
  }

  // ---- months a run left them out of, with days worked that nothing has paid
  const leftOutBonus: BonusMonth[] = [];
  for (const m of raw.leftOutMonths ?? []) {
    const periodFrom = m.input.period.from;
    const month = periodFrom.slice(0, 7);
    const engineIssues: Issue[] = [];
    let calc;
    try {
      calc = computePeriod(book, m.input, engineIssues);
    } catch (error) {
      issues.push(
        settlementIssue('ENGINE_BLOCKED', 'blocking', { codes: `${month}: ${errorText(error)}` }),
      );
      continue;
    }
    const blocking = engineIssues.filter((i) => i.severity === 'blocking').map((i) => i.code);
    if (blocking.length > 0)
      issues.push(
        settlementIssue('ENGINE_BLOCKED', 'blocking', { codes: [...new Set(blocking)].join(',') }),
      );
    leftOutBonus.push({
      periodFrom,
      bonusWage: calc.facts.wageBases?.['bonus_wage'] ?? 0n,
      daysWorked: calc.facts.time?.payableDays ?? '0',
      minimumWageMonthly: m.minimumWageMonthly,
    });
    // Salary only: what another part of payroll had for that month reaches the final one by itself.
    const sums = new Map<string, { category: string; taxable: boolean; amount: bigint }>();
    const read = new Set<string>();
    for (const line of calc.earnings.lines) {
      if (!line.code.startsWith('earning.') || !line.category || line.amount <= 0n) continue;
      const key = `${line.category}${line.taxable ? '' : '_x'}`;
      const sum = sums.get(key) ?? {
        category: line.category,
        taxable: line.taxable ?? true,
        amount: 0n,
      };
      sums.set(key, { ...sum, amount: sum.amount + line.amount });
      for (const id of line.versionIds) read.add(id);
    }
    for (const [key, sum] of sums)
      items.push({
        code: `left_${month.replace('-', '_')}_${codeOf(key)}`,
        group: 'left_out',
        label: 'settlement.item.leftOut',
        labelParams: { month: monthWords(periodFrom), wage: sum.category },
        kind: 'earning',
        amount: sum.amount,
        category: sum.category,
        taxable: sum.taxable,
        explain: [
          factsBlock('settlement.explain.leftOut', [
            ['month', month],
            ['days', calc.facts.time?.payableDays ?? '0'],
          ]),
        ],
        versionIds: [...read],
      });
    versionIds.push(...read);
  }

  // ---- notice
  const shortfall = Math.max(raw.notice.requiredDays - raw.notice.servedDays, 0);
  let notice: NoticeOutcome = {
    requiredDays: raw.notice.requiredDays,
    servedDays: raw.notice.servedDays,
    shortfallDays: shortfall,
    treatment: 'none',
    amount: 0n,
  };
  const treatment: NoticeOutcome['treatment'] =
    shortfall === 0
      ? 'none'
      : (raw.reason === 'resignation' && policy.recoverNoticeShortfall) ||
          (raw.reason === 'abandonment' &&
            (policy.recoverNoticeOnAbandonment ?? policy.recoverNoticeShortfall))
        ? 'recover'
        : EMPLOYER_ENDED.includes(raw.reason) && policy.payNoticeShortfall
          ? 'pay'
          : 'none';
  if (treatment !== 'none') {
    try {
      const out = rated(policy.noticeFormula, String(shortfall), 'policy:settlement_policy.notice');
      versionIds.push(...out.versionIds);
      notice = { ...notice, treatment, amount: out.amount };
      const explain = [
        factsBlock('settlement.explain.notice', [
          ['required_days', String(raw.notice.requiredDays)],
          ['served_days', String(raw.notice.servedDays)],
          ['shortfall_days', String(shortfall)],
          ['reason', raw.reason],
        ]),
        ...out.explain,
      ];
      if (out.amount > 0n)
        items.push(
          treatment === 'pay'
            ? {
                code: 'notice_pay',
                group: 'notice',
                label: 'settlement.item.noticePay',
                labelParams: { days: String(shortfall) },
                kind: 'earning',
                amount: out.amount,
                category: policy.categories.noticePay,
                taxable: true,
                explain,
                versionIds: out.versionIds,
              }
            : {
                code: 'notice_recovery',
                group: 'notice',
                label: 'settlement.item.noticeRecovery',
                labelParams: { days: String(shortfall) },
                kind: 'recovery',
                amount: out.amount,
                recoveryType: policy.noticeRecoveryType,
                explain,
                versionIds: out.versionIds,
              },
        );
    } catch (error) {
      issues.push(
        settlementIssue('POLICY_FORMULA_INVALID', 'blocking', {
          field: 'notice',
          message: errorText(error),
        }),
      );
    }
  }

  // ---- gratuity
  let gratuity: GratuityOutcome | null = null;
  const forfeited = raw.reason === 'abandonment' && policy.forfeitGratuityOnAbandonment === true;
  if (forfeited) issues.push(settlementIssue('GRATUITY_FORFEITED', 'warning', {}));
  if (!raw.gratuityPaid && !forfeited) {
    try {
      gratuity = computeGratuity(book, {
        scope,
        joiningDate: serviceFrom,
        lastWorkingDay: lwd,
        lastWage: gratuityWage,
        isFixedTerm: raw.isFixedTerm,
        deathOrDisablement: raw.reason === 'death' || raw.reason === 'disablement',
      });
      versionIds.push(...gratuity.versionIds);
      if (!gratuity.eligible)
        issues.push(
          settlementIssue('GRATUITY_NOT_ELIGIBLE', 'info', {
            years: gratuity.serviceYears,
          }),
        );
    } catch (error) {
      issues.push(
        settlementIssue('RULE_MISSING', 'blocking', {
          pack: 'gratuity',
          message: errorText(error),
        }),
      );
    }
  }
  if (gratuity && gratuity.amount > 0n && taxRulesOk) {
    let split: Split = { exempt: 0n, explain: [], versionIds: [] };
    if (heirsExempt) split = heirsSplit(gratuity.amount);
    else {
      try {
        const out = ctx.components(SEPARATION_TAX_PACK, 'gratuity_exemption', lwd, {
          gratuity_paid: gratuity.amount,
          statutory_gratuity: gratuity.amount,
        });
        split = {
          exempt: moneyValue(out.values.get('exempt')),
          explain: out.explain.map((e) => ({
            title: `components:${SEPARATION_TAX_PACK}.gratuity_exemption`,
            params: { component: e.name },
            steps: e.steps,
          })),
          versionIds: out.versionIds,
        };
        versionIds.push(...out.versionIds);
      } catch (error) {
        issues.push(
          settlementIssue('RULE_EVALUATION_FAILED', 'blocking', {
            pack: SEPARATION_TAX_PACK,
            message: errorText(error),
          }),
        );
      }
    }
    items.push(
      ...splitItems(
        {
          code: 'gratuity',
          group: 'gratuity',
          label: 'settlement.item.gratuity',
          labelParams: { years: gratuity.countableYears },
          kind: 'earning',
          category: policy.categories.gratuity,
          explain: gratuity.explain,
          versionIds: gratuity.versionIds,
        },
        gratuity.amount,
        split,
      ),
    );
  }

  // ---- bonus (pro rata for the accounting year to the last working day) and ex-gratia
  let bonus: BonusOutcome | null = null;
  if (raw.bonusMonths) {
    // The final period itself: its bonus wage and paid days come from the engine on the base input.
    const finalPeriod = computeEmployee(
      book,
      options.bonusFrom
        ? { ...options.bonusFrom, employment: { ...options.bonusFrom.employment, exitDate: lwd } }
        : base,
      { taxCalculator: salaryTaxCalculator },
    );
    const paid = raw.finalMonthPaid;
    const usable =
      paid !== undefined &&
      typeof paid.bonusWage === 'bigint' &&
      paid.bonusWage >= 0n &&
      /^\d{1,2}(\.\d{1,3})?$/.test(paid.daysWorked) &&
      Number(paid.daysWorked) <= monthDays;
    if (paid !== undefined && !usable)
      issues.push(settlementIssue('INVALID_INPUT', 'blocking', { path: 'finalMonthPaid' }));
    const finalMonth: BonusMonth = {
      periodFrom: base.period.from,
      bonusWage: usable ? paid.bonusWage : (finalPeriod.facts.wageBases?.['bonus_wage'] ?? 0n),
      daysWorked: usable ? paid.daysWorked : (finalPeriod.facts.time?.payableDays ?? '0'),
      minimumWageMonthly:
        raw.bonusMonths.find((m) => m.periodFrom === base.period.from)?.minimumWageMonthly ?? 0n,
    };
    const leftOut = new Set(leftOutBonus.map((m) => m.periodFrom));
    const months = [
      ...raw.bonusMonths.filter(
        (m) => m.periodFrom !== base.period.from && !leftOut.has(m.periodFrom),
      ),
      ...leftOutBonus,
      finalMonth,
    ];
    try {
      bonus = computeBonus(book, {
        scope,
        date: lwd,
        months,
        ratePercent: policy.bonusRatePercent,
        exGratia: policy.exGratia,
      });
      versionIds.push(...bonus.versionIds);
      if (bonus.exclusion === 'below_days')
        issues.push(settlementIssue('BONUS_DAYS_SHORT', 'info', { days: bonus.daysWorked }));
      if (bonus.exclusion === 'above_wage')
        issues.push(settlementIssue('BONUS_ABOVE_WAGE', 'info', {}));
      if (bonus.bonus > 0n)
        items.push({
          code: 'bonus',
          group: 'bonus',
          label: 'settlement.item.bonus',
          labelParams: { rate: bonus.rateApplied, months: String(bonus.months.length) },
          kind: 'earning',
          amount: bonus.bonus,
          category: policy.categories.bonus,
          taxable: !heirsExempt,
          explain: bonus.explain,
          versionIds: bonus.versionIds,
        });
      if (bonus.exGratia > 0n)
        items.push({
          code: 'ex_gratia',
          group: 'ex_gratia',
          label: 'settlement.item.exGratia',
          kind: 'earning',
          amount: bonus.exGratia,
          category: policy.categories.exGratia,
          taxable: !heirsExempt,
          explain: bonus.exGratiaExplain,
          versionIds: bonus.versionIds,
        });
    } catch (error) {
      issues.push(
        settlementIssue('RULE_MISSING', 'blocking', { pack: 'bonus', message: errorText(error) }),
      );
    }
  }

  // ---- bonus of an earlier year approved in a bonus run, not yet paid to the person
  for (const e of raw.earlierBonus ?? []) {
    const year = codeOf(e.year);
    const explain = [
      factsBlock('settlement.explain.earlierBonus', [
        ['year', e.year],
        ['rate', e.rate],
        ['bonus', e.bonus],
        ['ex_gratia', e.exGratia],
      ]),
    ];
    if (e.bonus > 0n)
      items.push({
        code: `bonus_${year}`,
        group: 'bonus',
        label: 'settlement.item.earlierBonus',
        labelParams: { year: e.year, rate: e.rate },
        kind: 'earning',
        amount: e.bonus,
        category: policy.categories.bonus,
        taxable: !heirsExempt,
        explain,
        versionIds: [],
      });
    if (e.exGratia > 0n)
      items.push({
        code: `ex_gratia_${year}`,
        group: 'ex_gratia',
        label: 'settlement.item.earlierExGratia',
        labelParams: { year: e.year },
        kind: 'earning',
        amount: e.exGratia,
        category: e.exGratiaCategory,
        taxable: !heirsExempt,
        explain,
        versionIds: [],
      });
  }

  // ---- recoveries entered on the settlement
  for (const r of raw.recoveries) {
    if (r.amount <= 0n) continue;
    items.push({
      code: `rec_${codeOf(r.code)}`,
      group: 'recovery',
      label: 'settlement.item.recovery',
      labelParams: { what: r.label },
      kind: 'recovery',
      amount: r.amount,
      recoveryType: r.type,
      explain: [
        factsBlock('settlement.explain.recovery', [
          ['what', r.label],
          ['amount', r.amount],
        ]),
      ],
      versionIds: [],
    });
  }

  // ---- the leaving month was already paid: the difference, never touching statutory figures
  const balance = options.balance ?? 0n;
  if (balance !== 0n)
    items.push({
      code: balance > 0n ? 'paid_after_leaving' : 'short_paid',
      group: 'balance',
      label: balance > 0n ? 'settlement.item.paidAfterLeaving' : 'settlement.item.shortPaidBefore',
      kind: balance > 0n ? 'recovery' : 'earning',
      amount: balance > 0n ? balance : -balance,
      ...(balance > 0n
        ? { recoveryType: 'other' }
        : { category: 'other_excluded', taxable: false }),
      explain: [
        factsBlock('settlement.explain.paidAlready', [
          ['amount', balance > 0n ? balance : -balance],
        ]),
      ],
      versionIds: [],
    });

  // ---- the final period with every item, through the engine (statutory deductions, TDS, caps)
  const input: EmployeeInput = {
    ...base,
    oneOffEarnings: [
      ...base.oneOffEarnings,
      ...items.filter((i) => i.kind === 'earning').map(toEarning),
    ],
    deductions: [...base.deductions, ...items.filter((i) => i.kind !== 'earning').map(toDeduction)],
  };
  const engine = computeEmployee(book, input, { taxCalculator: salaryTaxCalculator });
  if (engine.status !== 'ok')
    issues.push(
      settlementIssue('ENGINE_BLOCKED', 'blocking', {
        codes: [
          ...new Set(engine.issues.filter((i) => i.severity === 'blocking').map((i) => i.code)),
        ].join(','),
      }),
    );
  const byCode = new Map(items.map((i) => [settlementLineCode(i), i]));
  const lines: PayLine[] = engine.lines.map((l) => {
    const item = byCode.get(l.code);
    return item
      ? {
          ...l,
          labelKey: item.label,
          labelParams: item.labelParams ?? {},
          explain: [...item.explain, ...l.explain],
          versionIds: uniq([...item.versionIds, ...l.versionIds]),
        }
      : l;
  });

  const heldTotal = raw.heldSalary.reduce((s, h) => s + h.net, 0n);
  if (raw.heldSalary.length > 0)
    issues.push(settlementIssue('HELD_SALARY', 'info', { months: String(raw.heldSalary.length) }));
  const recoverable = engine.carryForwards.reduce((s, c) => s + c.amount, 0n);
  const paidNow = engine.totals.net;
  const payable = paidNow + heldTotal;
  const net = payable - recoverable;
  if (recoverable > 0n)
    issues.push(settlementIssue('RECOVERABLE', 'warning', { amount: String(recoverable) }));
  if (net < 0n) issues.push(settlementIssue('NEGATIVE_NET', 'warning', { amount: String(-net) }));

  return {
    format: SETTLEMENT_FORMAT,
    status: issues.some((i) => i.severity === 'blocking') ? 'blocked' : 'ok',
    lastWorkingDay: lwd,
    reason: raw.reason,
    service,
    items,
    engine,
    lines,
    heldSalary: raw.heldSalary,
    encashment,
    notice,
    gratuity,
    bonus,
    rates: { basicDa, gross: fullGross, gratuityWage },
    totals: {
      gross: engine.totals.gross,
      deductions: engine.totals.deductions,
      paidNow,
      heldSalary: heldTotal,
      payable,
      recoverable,
      net,
      employerContributions: engine.totals.employerContributions,
    },
    issues,
    versionIds: uniqSorted([...versionIds, ...engine.pin.versionIds, ...full.pin.versionIds]),
  };
}

/** The engine line code of a settlement item (`oneoff.src.settlement.x`, `recovery.src.settlement.y`). */
export function settlementLineCode(i: Pick<SettlementItem, 'code' | 'kind'>): string {
  const code = `src.${SETTLEMENT_SOURCE_KEY}.${i.code}`;
  return i.kind === 'earning' ? `oneoff.${code}` : `${i.kind}.${code}`;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
/** "March 2026": the item's words go unchanged to the screen, the statement and the run. */
const monthWords = (date: string): string => {
  const { year, month } = parseDate(date);
  return `${MONTHS[month - 1]} ${year}`;
};

function toEarning(i: SettlementItem): OneOffEarning {
  return {
    code: `src.${SETTLEMENT_SOURCE_KEY}.${i.code}`,
    labelKey: i.label,
    amount: i.amount,
    category: i.category ?? 'other_allowances',
    taxable: i.taxable ?? true,
  };
}

function toDeduction(i: SettlementItem): DeductionInput {
  return {
    code: `src.${SETTLEMENT_SOURCE_KEY}.${i.code}`,
    labelKey: i.label,
    amount: i.amount,
    type: i.recoveryType ?? 'other',
    section: i.kind === 'recovery' ? 'recovery' : 'deduction',
  };
}
