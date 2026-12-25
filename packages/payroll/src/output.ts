import type { ExplainStep, Pin } from '@solarhr/rules';
import type { CarryForwardReason, PayPeriod } from './input';
import type { TaxSheet } from './tax/sheet';

export const RESULT_FORMAT = 'solarhr.payroll/1' as const;

/** Display order of sections on a payslip and in the result. */
export const SECTIONS = [
  'earnings',
  'arrears',
  'adjustments',
  'employer',
  'statutory',
  'deductions',
  'recoveries',
] as const;
export type LineSection = (typeof SECTIONS)[number];

/** How a line counts: earnings add to gross, deductions reduce net, employer lines add to cost. */
export type LineEffect = 'earning' | 'deduction' | 'employer';

/** A titled group of explain steps from the rules engine (one formula or component). */
export interface ExplainBlock {
  readonly title: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly steps: readonly ExplainStep[];
}

export interface PayLine {
  /** Stable code, e.g. `earning.basic`, `pf.employee`, `arrears.2026-07-01.earning.basic`. */
  readonly code: string;
  readonly section: LineSection;
  readonly effect: LineEffect;
  /** Translation key; parameters for it in `labelParams`. */
  readonly labelKey: string;
  readonly labelParams?: Readonly<Record<string, string>>;
  /** Paise actually paid or deducted in this period. */
  readonly amount: bigint;
  /** For deductions limited by the cap or by net pay: what was due before limiting. */
  readonly requested?: bigint;
  /** Wage bases (outputs of wages_definition.bases) this amount counted towards. */
  readonly wageBases: readonly string[];
  readonly taxable?: boolean;
  /** Start date of the period an arrears line belongs to. */
  readonly forPeriod?: string;
  readonly explain: readonly ExplainBlock[];
  /** Rule versions read to compute this line. */
  readonly versionIds: readonly string[];
}

export type IssueCode =
  | 'INVALID_INPUT'
  | 'INTERNAL_ERROR'
  | 'NOT_EMPLOYED_IN_PERIOD'
  | 'NO_SALARY_FOR_PERIOD'
  | 'STRUCTURE_INVALID'
  | 'STRUCTURE_EVALUATION_FAILED'
  | 'POLICY_FORMULA_INVALID'
  | 'UNKNOWN_WAGE_CATEGORY'
  | 'MISSING_INPUT'
  | 'NO_RULE'
  | 'NO_REGIME'
  | 'AMBIGUOUS_RULE'
  | 'PIN_VERSION_MISSING'
  | 'RULE_EVALUATION_FAILED'
  | 'RULE_UNVERIFIED'
  | 'LOP_EXCEEDS_PAYABLE_DAYS'
  | 'BELOW_MINIMUM_WAGE'
  | 'PT_ANNUAL_CAP_REACHED'
  | 'UNMAPPED_PACK_OUTPUT'
  | 'STATUTORY_DEDUCTIONS_EXCEED_CAP'
  | 'CARRIED_FORWARD'
  | 'NEGATIVE_NET'
  | 'TDS_NEGATIVE_CLAMPED'
  | 'TDS_SHORTFALL'
  | 'TDS_CARRY_IGNORED'
  | 'TAX_NIL_PAY_MONTH'
  | 'TAX_NO_PAY_GROUP'
  | 'MISSING_HISTORY'
  | 'HISTORY_IGNORED'
  | 'HISTORY_BLOCKED'
  | 'TAX_YEAR_MISMATCH'
  | 'TAX_REGIME_CHANGED'
  | 'TAX_REGIME_CHANGE_NOT_ALLOWED'
  | 'TAX_UNKNOWN_HEAD'
  | 'TAX_HISTORY_INCOMPLETE'
  | 'TAX_PROOFS_PENDING'
  | 'TAX_EXCESS_DEDUCTED'
  // WP-39: payments after exit.
  | 'EMPLOYED_IN_PERIOD'
  | 'AFTER_EXIT_NOTHING_TO_PAY'
  | 'AFTER_EXIT_TAX_TAKES_ALL'
  | 'TAX_NO_PAN';

export interface Issue {
  readonly code: IssueCode;
  readonly severity: 'warning' | 'blocking';
  readonly params: Readonly<Record<string, string>>;
}

export interface CarryForward {
  readonly code: string;
  readonly type: string;
  readonly amount: bigint;
  readonly reason: CarryForwardReason;
}

export interface Totals {
  /** Sum of earning lines (earnings, arrears and adjustments with effect `earning`). */
  readonly gross: bigint;
  /** Sum of deduction lines. */
  readonly deductions: bigint;
  /** gross − deductions; never negative. */
  readonly net: bigint;
  /** Sum of employer lines. */
  readonly employerContributions: bigint;
  /** gross + employer contributions. */
  readonly employerCost: bigint;
}

export interface Facts {
  readonly time?: {
    readonly employedFrom: string;
    readonly employedTo: string;
    readonly employedDays: string;
    readonly basisDays: string;
    readonly payableDays: string;
    readonly lopDays: string;
  };
  /** Statutory wage bases for the period (whole-window evaluation). */
  readonly wageBases?: Readonly<Record<string, bigint>>;
  readonly pf?: {
    readonly contributionWage: bigint;
    readonly segments: number;
    readonly strategy: string;
  };
  readonly esi?: {
    readonly covered: boolean;
    readonly contributionPeriod: string;
    readonly segments: number;
    readonly strategy: string;
  };
  readonly tax?: Readonly<Record<string, string>>;
  /**
   * WP-39: a payment after exit (input `afterExit`). The last day of employment, and for each
   * contribution and levy whether the `after_exit_payments` pack applied it to this payment.
   */
  readonly afterExit?: {
    readonly exitDate: string;
    readonly applied: {
      readonly pf: boolean;
      readonly esi: boolean;
      readonly pt: boolean;
      readonly lwf: boolean;
    };
    readonly panOnRecord: boolean;
  };
}

export interface Pins {
  /** Versions used for this period's own calculation. */
  readonly current: Pin;
  /** Versions used to recompute each earlier period for arrears, by period start. */
  readonly arrears: Readonly<Record<string, Pin>>;
}

export interface EmployeeResult {
  readonly format: typeof RESULT_FORMAT;
  readonly employeeId: string;
  readonly period: PayPeriod;
  /** blocked: at least one blocking issue; the result must not be locked. */
  readonly status: 'ok' | 'blocked';
  readonly lines: readonly PayLine[];
  readonly totals: Totals;
  readonly carryForwards: readonly CarryForward[];
  readonly facts: Facts;
  readonly issues: readonly Issue[];
  readonly pins: Pins;
  /** Every rule version used (union of `pins`). */
  readonly pin: Pin;
  /** Tax calculator that produced the TDS line. */
  readonly taxCalculator: string;
  /** Tax sheet, when the calculator produces one (salary tax calculator, WP-35). */
  readonly taxSheet?: TaxSheet;
}

export interface EstablishmentCharge {
  readonly entity: string;
  readonly period: PayPeriod;
  readonly totalEpfWages: bigint;
  readonly adminCharges: bigint;
  /** Sum of per-employee admin lines. */
  readonly employeeShares: bigint;
  /** adminCharges − employeeShares (the establishment minimum and rounding). */
  readonly topUp: bigint;
  readonly explain: readonly ExplainBlock[];
  readonly pin: Pin;
}

export interface RunResult {
  readonly format: typeof RESULT_FORMAT;
  readonly runId: string;
  readonly employees: readonly EmployeeResult[];
  readonly establishments: readonly EstablishmentCharge[];
  readonly totals: Totals & {
    readonly employees: number;
    readonly blocked: number;
    /** Employer cost including establishment top-ups. */
    readonly employerCostWithEstablishment: bigint;
  };
  readonly issues: readonly Issue[];
  /** Every rule version used anywhere in the run. */
  readonly pin: Pin;
}
