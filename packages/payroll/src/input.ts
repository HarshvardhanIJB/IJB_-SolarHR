/**
 * Payroll inputs: typed, validated with zod, serialisable with the bigint-safe JSON in json.ts.
 * Money is bigint paise; day counts and percentages are exact decimal strings. Nothing here
 * carries a statutory value: rates, ceilings, slabs and rounding come from rule packs or from
 * the company policy formulas below.
 */
import { IDENT, isBusinessDate, scopeSchema, type BusinessDate } from '@solarhr/rules';
import { z } from 'zod';
import { taxDetailsSchema, taxPolicySchema } from './tax/inputs';

const date = z.string().refine(isBusinessDate, 'Expected a real YYYY-MM-DD date.');
const money = z.bigint();
const amount = z.bigint().nonnegative();
/** Non-negative exact decimal: day counts, percentages ("1.5", "12"). */
const decimal = z.string().regex(/^\d{1,6}(\.\d{1,4})?$/, 'Expected a non-negative decimal.');
const ident = z.string().regex(IDENT, 'Use lowercase letters, digits and _.');
/** Line, recovery and type codes. */
const code = z.string().regex(/^[a-z][a-z0-9_.-]{0,95}$/, 'Invalid code.');
const labelKey = z.string().min(1).max(200);

export const payPeriodSchema = z
  .strictObject({ from: date, to: date, payDate: date })
  .refine((p) => p.from <= p.to, 'Period ends before it starts.');
export type PayPeriod = z.infer<typeof payPeriodSchema>;

/** A value for a salary-structure variable, typed like the formula language. */
export const variableValueSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('money'), value: money }),
  z.strictObject({
    type: z.literal('number'),
    value: z.string().regex(/^-?\d{1,18}(\.\d{1,8})?$/, 'Expected a decimal.'),
  }),
  z.strictObject({ type: z.literal('boolean'), value: z.boolean() }),
  z.strictObject({ type: z.literal('text'), value: z.string().max(200) }),
  z.strictObject({ type: z.literal('date'), value: date }),
]);
export type VariableValue = z.infer<typeof variableValueSchema>;

/**
 * One salary-structure component in the rules formula language. With `pay` it is paid as an
 * earning; without it, it is a working value other components read (CTC splits and the like).
 */
export const structureComponentSchema = z.strictObject({
  name: ident,
  formula: z.string().max(4000),
  eligibility: z.string().max(4000).optional(),
  result: z.enum(['money', 'number', 'boolean']).optional(),
  labelKey: labelKey.optional(),
  pay: z
    .strictObject({
      /** A `wages_definition.bases` variable (pay category in law), e.g. basic, hra. */
      category: ident,
      /** Prorated for joiners, leavers and loss of pay. */
      prorate: z.boolean(),
      /** Counts towards taxable salary for TDS. */
      taxable: z.boolean(),
    })
    .optional(),
});
export type StructureComponent = z.infer<typeof structureComponentSchema>;

/** Effective-dated salary: a revision is a new version; arrears follow from the dates. */
export const salaryVersionSchema = z.strictObject({
  effectiveFrom: date,
  components: z.array(structureComponentSchema).min(1).max(200),
  variables: z.record(ident, variableValueSchema),
});
export type SalaryVersion = z.infer<typeof salaryVersionSchema>;

export const statutorySettingsSchema = z.strictObject({
  /** null = not a PF member. */
  pf: z
    .strictObject({
      /** Contributions on wages up to the ceiling (true) or on full wages (false). */
      restrictToCeiling: z.boolean(),
      epsMember: z.boolean(),
      ageYears: z.number().int().min(0).max(120),
      /** Voluntary PF: a fixed amount, or a percent of the PF contribution wage. */
      voluntary: z
        .union([z.strictObject({ amount }), z.strictObject({ percent: decimal })])
        .optional(),
    })
    .nullable(),
  esi: z.strictObject({
    /** Covered earlier in the current contribution period (carried by the caller). */
    coveredEarlierInPeriod: z.boolean(),
    isDisabled: z.boolean(),
    withinDisabilityWaiver: z.boolean(),
  }),
  professionalTax: z.strictObject({ isWoman: z.boolean(), exempt: z.boolean() }),
  lwf: z.strictObject({ applicable: z.boolean() }),
  /** Zone and skill keys of the minimum-wage order; null = HR marked the check not applicable. */
  minimumWage: z
    .strictObject({ zone: z.string().min(1).max(64), skill: z.string().min(1).max(64) })
    .nullable(),
});
export type StatutorySettings = z.infer<typeof statutorySettingsSchema>;

export const timeInputSchema = z.strictObject({
  /** Loss-of-pay days in this period (half days allowed). */
  lopDays: decimal,
  /** Needed only for the working_days proration method. */
  workingDays: z.strictObject({ inPeriod: decimal, employed: decimal }).optional(),
  /** Loss of pay reported late for an earlier, already-paid period. */
  lateLop: z
    .array(z.strictObject({ periodFrom: date, days: decimal }))
    .max(24)
    .optional(),
});
export type TimeInput = z.infer<typeof timeInputSchema>;

export const oneOffEarningSchema = z.strictObject({
  code,
  labelKey: labelKey.optional(),
  amount,
  /** `wages_definition.bases` variable the payment belongs to (wage-base treatment). */
  category: ident,
  taxable: z.boolean(),
});
export type OneOffEarning = z.infer<typeof oneOffEarningSchema>;

/** A one-off deduction or a loan / advance instalment. */
export const deductionInputSchema = z.strictObject({
  code,
  labelKey: labelKey.optional(),
  amount,
  /** Priority type, ranked by `policy.recoveryPriority`. */
  type: code,
  section: z.enum(['deduction', 'recovery']),
  /** Payment to a cooperative society (raises the deduction cap where the pack says so). */
  cooperative: z.boolean().optional(),
});
export type DeductionInput = z.infer<typeof deductionInputSchema>;

export const carryForwardReasonSchema = z.enum([
  'DEDUCTION_CAP',
  'NET_PAY_INSUFFICIENT',
  'NEGATIVE_NET',
]);
export type CarryForwardReason = z.infer<typeof carryForwardReasonSchema>;

/** Amount left unrecovered by an earlier period, recovered like any other recovery. */
export const carryForwardInputSchema = z.strictObject({
  code,
  amount,
  type: code,
  reason: carryForwardReasonSchema,
  fromPeriod: date,
});
export type CarryForwardInput = z.infer<typeof carryForwardInputSchema>;

export const taxInputSchema = z.strictObject({
  /** income_tax.computation `tax_regime`. */
  regime: z.enum(['new', 'old']),
  ageBand: z.enum(['below_60', '60_to_79', '80_plus']),
  resident: z.boolean(),
  /**
   * Override of the last day of the tax year this pay date falls in. Omitted: read from
   * `income_tax.tax_year_end` at the pay date (WP-35).
   */
  taxYearEnd: date.optional(),
  ytdTaxableSalary: money,
  ytdTds: amount,
  /** Annual, already limited to what the regime allows (WP-35 supplies these). */
  otherIncome: money.optional(),
  deductions: amount.optional(),
  /** Declarations, proofs, previous employers, rent, perquisites (salary tax calculator). */
  details: taxDetailsSchema.optional(),
});
export type TaxInput = z.infer<typeof taxInputSchema>;

export const ytdSchema = z.strictObject({
  /** Professional tax deducted so far in the year its annual cap applies to. */
  professionalTax: amount,
  /** Gross earned earlier in the current professional-tax basis period (half-year states). */
  ptBasisGrossBefore: amount,
});
export type YearToDate = z.infer<typeof ytdSchema>;

export const MID_PERIOD_STRATEGIES = ['apportion_wages', 'apportion_contributions'] as const;
export type MidPeriodStrategy = (typeof MID_PERIOD_STRATEGIES)[number];
const strategy = z.enum(MID_PERIOD_STRATEGIES);

/**
 * Company payroll policy. Every rounding the engine needs beyond the packs is a formula here, so
 * the engine never picks one. Variables available to each formula are listed with it.
 */
export const policySchema = z.strictObject({
  proration: z.discriminatedUnion('method', [
    z.strictObject({ method: z.literal('calendar_days') }),
    z.strictObject({ method: z.literal('fixed_days'), days: z.number().int().min(1).max(31) }),
    z.strictObject({ method: z.literal('working_days') }),
  ]),
  formulas: z.strictObject({
    /** money ← full_amount (money), payable_days (number), basis_days (number). */
    prorate: z.string().max(4000),
    /** money ← amount (money), part_days (number), total_days (number). */
    apportion: z.string().max(4000),
    /** money ← wage (money), days (number). ESI average daily wage. */
    averageDailyWage: z.string().max(4000),
    /** money ← remaining_tax (money), remaining_periods (number). TDS instalment. */
    tdsInstalment: z.string().max(4000),
    /** money ← contribution_wage (money), vpf_rate (number). Voluntary PF given as a percent. */
    voluntaryPf: z.string().max(4000).optional(),
  }),
  /** How a pack version change inside the period is applied (see statutory.ts). */
  midPeriod: z
    .strictObject({ default: strategy, byPack: z.record(ident, strategy).optional() })
    .optional(),
  /** Deduction and recovery types in the order they are recovered. Unlisted types go last. */
  recoveryPriority: z.array(code).max(50),
  /** Salary tax calculator policy (one-off method, proof cut-off). */
  tax: taxPolicySchema.optional(),
});
export type PayrollPolicy = z.infer<typeof policySchema>;

export const afterExitSchema = z.strictObject({
  /** A PAN is on record for the payee (else the pack's rule for a missing PAN applies). */
  panOnRecord: z.boolean(),
});
export type AfterExitInput = z.infer<typeof afterExitSchema>;

const employeeFields = {
  employeeId: z.string().min(1).max(64),
  period: payPeriodSchema,
  /** Rule scope: country, state (PT, LWF, minimum wage), legal entity, grade. */
  scope: scopeSchema,
  employment: z.strictObject({ joiningDate: date, exitDate: date.optional() }),
  /**
   * Regular pay needs at least one salary version (the engine blocks NO_SALARY_FOR_PERIOD
   * without one); a payment after exit carries none.
   */
  salary: z.array(salaryVersionSchema).max(60),
  statutory: statutorySettingsSchema,
  time: timeInputSchema,
  oneOffEarnings: z.array(oneOffEarningSchema).max(100),
  deductions: z.array(deductionInputSchema).max(100),
  carryForwards: z.array(carryForwardInputSchema).max(100),
  tax: taxInputSchema,
  ytd: ytdSchema,
  policy: policySchema,
  /**
   * WP-39: a payment made after the employment ended (`employment.exitDate` before the period).
   * An explicit mode, never a fallback: without it a person with no employment in the period is
   * refused (NOT_EMPLOYED_IN_PERIOD). With it the period carries the one-off items only: no
   * salary, no payable days, no attendance or leave; each contribution and levy applies only as
   * the `after_exit_payments` pack says; tax is worked out as for a leaver (no months left).
   */
  afterExit: afterExitSchema.optional(),
};

/** Inputs of an already-paid period, as stored with its result (history for arrears). */
export const periodInputSchema = z.strictObject(employeeFields);
export type PeriodInput = z.infer<typeof periodInputSchema>;

/**
 * Earlier periods for arrears. `result` is the stored result of that period (EmployeeResult);
 * `pin`, when supplied, recomputes the period with exactly those rule versions; without it the
 * period is resolved afresh (so a retrospective rule correction shows as arrears).
 */
export const priorPeriodSchema = z.strictObject({
  input: periodInputSchema,
  result: z.custom<unknown>((v) => typeof v === 'object' && v !== null, 'Stored result missing.'),
  pin: z.strictObject({ versionIds: z.array(z.string()).max(10000) }).optional(),
});

export const employeeInputSchema = z.strictObject({
  ...employeeFields,
  history: z.array(priorPeriodSchema).max(36),
});
export type EmployeeInput = z.infer<typeof employeeInputSchema>;

export interface RunInput {
  readonly runId: string;
  readonly employees: readonly EmployeeInput[];
}

export type { BusinessDate };
