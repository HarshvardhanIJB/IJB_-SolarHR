/**
 * The tax sheet (TAX-03): an ordered, typed account of one employee's tax for the year under both
 * regimes and of this period's TDS, from gross salary to the amount deducted. Every line has a
 * stable key, a translation label key (no English sentences), the amount in paise, the statutory
 * reference from the pack, explain steps from the rules engine and the rule versions read. It
 * holds only the employee's own figures, so it can be shown to them as is; the same inputs and
 * pin give a byte-identical sheet.
 */
import type { PayPeriod } from '../input';
import type { ExplainBlock } from '../output';
import type { TaxMonthRecord, TaxRegime } from './inputs';

export const TAX_SHEET_FORMAT = 'solarhr.taxsheet/1' as const;

/**
 * income: adds to income · exempt: exempt part of income · deduction: subtracted from income ·
 * total: a subtotal · tax: tax computed · credit: tax already paid or relief · info: a working
 * value (counts and dates are in labelParams).
 */
export type TaxSheetRole = 'income' | 'exempt' | 'deduction' | 'total' | 'tax' | 'credit' | 'info';

export interface TaxSheetLine {
  /** Stable key, unique within its list (e.g. `salary.current.projected`, `deduction.health_self`). */
  readonly key: string;
  /** Translation key: `tax.sheet.<key without head-specific suffix>`. */
  readonly labelKey: string;
  readonly labelParams?: Readonly<Record<string, string>>;
  readonly role: TaxSheetRole;
  /** Paise. */
  readonly amount: bigint;
  /** Section or rule under the law in force (from the pack), e.g. `{ law: 'it_act_2025', section: '126' }`. */
  readonly reference?: { readonly law: string; readonly section: string };
  readonly explain: readonly ExplainBlock[];
  readonly versionIds: readonly string[];
}

/** The year's computation under one regime, with the inputs the employee gave. */
export interface RegimeComputation {
  readonly regime: TaxRegime;
  readonly lines: readonly TaxSheetLine[];
  /** Tax for the year including this period's one-off payments, after relief. */
  readonly annualTax: bigint;
  /** The same without this period's one-off payments. */
  readonly annualTaxWithoutOneOffs: bigint;
}

export interface RegimeComparison {
  readonly new: bigint;
  readonly old: bigint;
  /** Lower tax for the year; the employee chooses, the sheet only reports. */
  readonly lower: TaxRegime | 'equal';
  readonly difference: bigint;
}

export interface TaxSheet {
  readonly format: typeof TAX_SHEET_FORMAT;
  readonly calculator: string;
  readonly employeeId: string;
  readonly period: PayPeriod;
  readonly law: string;
  readonly taxYear: string;
  readonly taxYearStart: string;
  readonly taxYearEnd: string;
  readonly regime: {
    readonly requested: TaxRegime;
    readonly applied: TaxRegime;
    readonly default: TaxRegime;
    /** `changed`: a change from `regimeSoFar` was accepted; `refused`: the pack did not allow it. */
    readonly change: 'none' | 'changed' | 'refused';
  };
  /** Only proof-verified claims counted this period (policy cut-off reached). */
  readonly proofsOnly: boolean;
  /**
   * Months ('YYYY-MM') the person's pay group locked its run without paying them: counted as months
   * with no pay (no HRA, so no rent in the HRA test). Absent when there are none.
   */
  readonly nilPayMonths?: readonly string[];
  readonly comparison: RegimeComparison;
  /** Both regimes, `new` first. */
  readonly regimes: readonly RegimeComputation[];
  readonly tds: {
    readonly method: 'tax_in_month' | 'spread';
    readonly lines: readonly TaxSheetLine[];
    readonly amount: bigint;
  };
  /** To be stored and passed back in `tax.details.months` next period. */
  readonly monthRecord: TaxMonthRecord;
  readonly versionIds: readonly string[];
}
