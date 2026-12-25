/**
 * Inputs of the salary tax calculator (WP-35): declarations and proofs, previous-employer
 * figures, rent, perquisites, other income and the stored record of earlier months of the tax
 * year. A later package stores and supplies them; here they arrive as data. No statutory value:
 * the keys (deduction heads, city keys, car bands) are matched against the income_tax pack.
 */
import { IDENT, isBusinessDate } from '@solarhr/rules';
import { z } from 'zod';

const date = z.string().refine(isBusinessDate, 'Expected a real YYYY-MM-DD date.');
const money = z.bigint();
const amount = z.bigint().nonnegative();
const key = z.string().regex(IDENT, 'Use lowercase letters, digits and _.');
const code = z.string().regex(/^[a-z][a-z0-9_.-]{0,95}$/, 'Invalid code.');
export const taxRegimeSchema = z.enum(['new', 'old']);
export type TaxRegime = z.infer<typeof taxRegimeSchema>;

/** A declared amount and the part of it supported by verified proof (TAX-02). */
export const claimSchema = z.strictObject({
  declared: amount,
  /** Proof-verified amount; omitted = no proof verified yet. */
  verified: amount.optional(),
});
export type Claim = z.infer<typeof claimSchema>;

/**
 * One earlier pay period of this tax year as stored after it was paid (the calculator returns
 * it as `TaxSheet.monthRecord`). Needed for the month-by-month HRA test and for perquisites and
 * professional tax already counted.
 */
export const taxMonthRecordSchema = z.strictObject({
  periodFrom: date,
  /** Taxable pay of the period (structure, one-offs, arrears). */
  taxableSalary: money,
  /** HRA received in the period. */
  hraReceived: amount,
  /** Salary for the HRA test (wage categories the pack marks basic_salary). */
  basicSalary: amount,
  professionalTax: amount,
  tds: amount,
  regime: taxRegimeSchema,
  /**
   * The person's pay group locked its run for this period without paying them (left out, or not
   * in it): a month known to have paid nothing, not a month nothing is known about.
   */
  nilPay: z.literal(true).optional(),
});
export type TaxMonthRecord = z.infer<typeof taxMonthRecordSchema>;

export const rentSchema = z
  .strictObject({
    from: date,
    to: date,
    monthlyRent: amount,
    /** `income_tax.hra_city_class` key of the place of accommodation (e.g. "mumbai"). */
    city: key,
    /** Rent receipts verified (counts after the proof cut-off only when true). */
    verified: z.boolean().optional(),
  })
  .refine((r) => r.from <= r.to, 'Rent ends before it starts.');
export type RentInput = z.infer<typeof rentSchema>;

export const taxDetailsSchema = z.strictObject({
  /** `income_tax.tax_year` the year-to-date figures belong to; a mismatch blocks. */
  taxYear: z.string().min(1).max(20).optional(),
  /** Regime applied to TDS earlier in this tax year (omit in the first period). */
  regimeSoFar: taxRegimeSchema.optional(),
  /** Earlier periods of this tax year with this employer. */
  months: z.array(taxMonthRecordSchema).max(24).optional(),
  /** Months ('YYYY-MM') the person was employed but in no pay group: nobody decided their pay. */
  monthsWithoutPayGroup: z
    .array(z.string().regex(/^\d{4}-\d{2}$/, 'Expected YYYY-MM.'))
    .max(24)
    .optional(),
  rent: z.array(rentSchema).max(24).optional(),
  /** Deduction head (`claim_<head>` of income_tax.deductions) → claim, annual. */
  claims: z.record(key, claimSchema).optional(),
  /** Children allowances received in the year (annual, also part of taxable pay). */
  allowances: z
    .strictObject({
      children: z.number().int().min(0).max(20),
      educationAllowance: amount,
      hostelAllowance: amount,
    })
    .optional(),
  /** Perquisites valued outside the packs (annual taxable value). */
  perquisites: z
    .array(z.strictObject({ code, labelKey: z.string().min(1).max(200).optional(), amount }))
    .max(50)
    .optional(),
  /** Car used partly for private purposes; valued by `income_tax.motor_car_perquisite`. */
  motorCar: z
    .strictObject({
      costBearer: key,
      engineBand: key,
      withDriver: z.boolean(),
      from: date,
      to: date.optional(),
    })
    .optional(),
  /** Salary from earlier employers in this tax year (their statement of salary and TDS). */
  previousEmployers: z
    .array(
      z.strictObject({
        grossSalary: amount,
        /** Exemptions already allowed by that employer. */
        exemptions: amount,
        professionalTax: amount,
        tds: amount,
      }),
    )
    .max(10)
    .optional(),
  houseProperty: z
    .strictObject({
      /** Interest on a self-occupied property (annual). */
      selfOccupiedInterest: claimSchema,
      /** Income from let-out property after its own deductions (negative = loss). */
      letOutIncome: money,
    })
    .optional(),
  /** Income from other sources declared (annual, ≥ 0: TDS may only be reduced for a house-property loss). */
  otherIncome: amount.optional(),
  /** For the parents' health-insurance limit. */
  parentsSenior: z.boolean().optional(),
  /** Relief for salary arrears of earlier years (Form 10E computation), annual. */
  arrearsRelief: amount.optional(),
});
export type TaxDetails = z.infer<typeof taxDetailsSchema>;

/** Company tax policy for the calculator. */
export const taxPolicySchema = z.strictObject({
  /**
   * One-off payments (bonus, arrears): `tax_in_month` deducts the extra tax they cause in the
   * month paid; `spread` adds it to the tax spread over this and the remaining periods.
   */
  oneOffMethod: z.enum(['tax_in_month', 'spread']),
  /** Calendar month (1–12) from which only proof-verified claims count; omit = declared always. */
  proofsRequiredFromMonth: z.number().int().min(1).max(12).optional(),
});
export type TaxPolicy = z.infer<typeof taxPolicySchema>;
