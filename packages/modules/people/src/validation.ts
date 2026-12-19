import { z } from 'zod';
import { ValidationError } from '@solarhr/core';
import { normalizeIndianMobile } from '@solarhr/module-org';

/*
 * Input rules for employee data. Format checks only (shape of an IFSC code, a pincode); values
 * that are policy (which relations count as dependants, how long probation lasts) are not decided
 * here. Error messages are translation keys under `errors.people.*`.
 */

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const PINCODE = /^[1-9]\d{5}$/;

export const isoDate = z
  .string()
  .regex(ISO_DATE, 'errors.people.badDate')
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'errors.people.badDate');

const text = (max: number) => z.string().trim().min(1, 'errors.people.required').max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === '' ? null : value))
    .nullable()
    .optional();
const optionalDate = isoDate.nullable().optional();

/** A mobile number in any usual Indian notation, stored as `+91XXXXXXXXXX`. */
export const mobile = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const normalised = normalizeIndianMobile(value);
    if (!normalised) {
      ctx.addIssue({ code: 'custom', message: 'errors.people.badPhone' });
      return z.NEVER;
    }
    return normalised;
  });
const optionalMobile = mobile.nullable().optional();

export const emailAddress = z
  .string()
  .trim()
  .toLowerCase()
  .max(200)
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'errors.people.badEmail');

export const detailsInput = z.object({
  preferredName: optionalText(80),
  dateOfBirth: optionalDate,
  gender: z.enum(['female', 'male', 'other', 'undisclosed']).nullable().optional(),
  maritalStatus: z
    .enum(['single', 'married', 'divorced', 'widowed', 'undisclosed'])
    .nullable()
    .optional(),
  /** Date of marriage (asked when the person is married). */
  dateOfMarriage: optionalDate,
  bloodGroup: z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']).nullable().optional(),
  nationality: optionalText(60),
  personalEmail: emailAddress.nullable().optional(),
  alternatePhone: optionalMobile,
  /** Contact fields of the person row itself (WP-10 columns). */
  workEmail: emailAddress.nullable().optional(),
  phone: optionalMobile,
});
export type DetailsInput = z.infer<typeof detailsInput>;

export const addressInput = z.object({
  kind: z.enum(['current', 'permanent']),
  line1: text(160),
  line2: optionalText(160),
  city: text(80),
  stateCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'errors.people.badState'),
  pincode: z.string().trim().regex(PINCODE, 'errors.people.badPincode'),
  effectiveFrom: isoDate,
});
export type AddressInput = z.infer<typeof addressInput>;

export const familyInput = z.object({
  id: z.uuid().optional(),
  relation: text(40),
  fullName: text(120),
  dateOfBirth: optionalDate,
  isDependent: z.boolean().default(false),
  occupation: optionalText(80),
});
export type FamilyInput = z.infer<typeof familyInput>;

export const nomineeInput = z.object({
  fullName: text(120),
  relation: text(40),
  dateOfBirth: optionalDate,
  /** Share in basis points: 100 % = 10 000. */
  shareBp: z.number().int().min(1, 'errors.people.badShare').max(10_000, 'errors.people.badShare'),
  /** Guardian of a nominee who is a minor. */
  guardianName: optionalText(120),
  guardianRelation: optionalText(40),
  guardianAddress: optionalText(300),
});
export type NomineeInput = z.infer<typeof nomineeInput>;

export const nominationInput = z.object({
  nominationType: z.enum(['pf', 'gratuity', 'insurance']),
  nominees: z.array(nomineeInput).max(10),
  effectiveFrom: isoDate,
});
export type NominationInput = z.infer<typeof nominationInput>;

/** Sum of shares in basis points; a nomination is valid when it is 0 (none) or exactly 10 000. */
export function nomineeTotal(nominees: readonly { shareBp: number }[]): number {
  return nominees.reduce((sum, nominee) => sum + nominee.shareBp, 0);
}

export function assertNomineeShares(nominees: readonly { shareBp: number }[]): void {
  if (nominees.length > 0 && nomineeTotal(nominees) !== 10_000) {
    throw new ValidationError('errors.people.nomineeTotal');
  }
}

export const emergencyInput = z.object({
  id: z.uuid().optional(),
  fullName: text(120),
  relation: text(40),
  phone: mobile,
  alternatePhone: optionalMobile,
  priority: z.number().int().min(1).max(5).default(1),
});
export type EmergencyInput = z.infer<typeof emergencyInput>;

export const educationInput = z.object({
  id: z.uuid().optional(),
  level: z.enum([
    'secondary',
    'higher_secondary',
    'diploma',
    'graduate',
    'post_graduate',
    'doctorate',
    'other',
  ]),
  qualification: text(120),
  institution: text(160),
  boardOrUniversity: optionalText(160),
  yearOfPassing: z.number().int().min(1950).max(2100).nullable().optional(),
  result: optionalText(40),
});
export type EducationInput = z.infer<typeof educationInput>;

export const experienceInput = z
  .object({
    id: z.uuid().optional(),
    employer: text(160),
    designation: text(120),
    fromDate: isoDate,
    toDate: optionalDate,
    reasonForLeaving: optionalText(200),
  })
  .refine((value) => !value.toDate || value.toDate >= value.fromDate, 'errors.people.badRange');
export type ExperienceInput = z.infer<typeof experienceInput>;

export const bankInput = z.object({
  accountHolderName: text(120),
  bankName: text(120),
  branch: optionalText(120),
  ifsc: z.string().trim().toUpperCase().regex(IFSC, 'errors.people.badIfsc'),
  /** Nine-digit MICR code of the branch (optional: not every proof shows one). */
  micr: z
    .string()
    .trim()
    .regex(/^\d{9}$/, 'errors.people.badMicr')
    .nullable()
    .optional(),
  accountType: z.enum(['savings', 'current']).default('savings'),
  accountNumber: z.string().trim().min(1, 'errors.people.required').max(40),
  effectiveFrom: isoDate,
});
export type BankInput = z.infer<typeof bankInput>;

export const employmentDetailsInput = z.object({
  dateOfJoining: optionalDate,
  employmentType: z
    .enum(['permanent', 'fixed_term', 'probation', 'intern', 'consultant'])
    .optional(),
  confirmationDate: optionalDate,
  contractEndDate: optionalDate,
  exitDate: optionalDate,
  exitReason: optionalText(200),
});
export type EmploymentDetailsInput = z.infer<typeof employmentDetailsInput>;

/** Parses with a zod schema and rethrows the first issue as a translated validation error. */
export function parseInput<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const message = result.error.issues[0]?.message ?? '';
  throw new ValidationError(message.startsWith('errors.') ? message : 'errors.people.invalid');
}

/** `2026-11-20` minus one day. */
export function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------------------------
// Joiner data (onboarding): identity documents, earlier provident fund, nomination lists,
// references and declarations.

export const identityDocumentInput = z.object({
  kind: z.enum(['passport', 'driving_licence']),
  /** The number as typed; sealed, never stored in clear. */
  number: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9 /-]{4,24}$/, 'errors.people.badIdentityNumber'),
  expiryDate: isoDate.nullable().optional(),
  issuingCountry: optionalText(60),
  effectiveFrom: isoDate,
});
export type IdentityDocumentInput = z.infer<typeof identityDocumentInput>;

export const pfHistoryInput = z
  .object({
    previousMember: z.boolean(),
    previousAccount: optionalText(40),
    previousEstablishment: optionalText(160),
    dateOfLeaving: optionalDate,
    schemeCertificateNo: optionalText(40),
    pensionWithdrawn: z.boolean().nullable().optional(),
    internationalWorker: z.boolean(),
    country: optionalText(60),
    effectiveFrom: isoDate,
  })
  .refine(
    (value) => !value.internationalWorker || !!value.country,
    'errors.people.countryRequired',
  );
export type PfHistoryInput = z.infer<typeof pfHistoryInput>;

export const nominationMemberInput = z.object({
  fullName: text(120),
  relation: text(40),
  dateOfBirth: optionalDate,
  residingWithMember: z.boolean().nullable().optional(),
  residence: optionalText(200),
});
export const nominationMembersInput = z.object({
  kind: z.enum(['pension', 'esi']),
  members: z.array(nominationMemberInput).max(12),
  effectiveFrom: isoDate,
});
export type NominationMembersInput = z.infer<typeof nominationMembersInput>;

export const referenceInput = z.object({
  id: z.uuid().optional(),
  fullName: text(120),
  relationship: text(60),
  organisation: optionalText(160),
  phone: mobile,
  email: emailAddress.nullable().optional(),
});
export type ReferenceInput = z.infer<typeof referenceInput>;

export const declarationInput = z
  .object({
    kind: z.enum(['health', 'legal']),
    hasItems: z.boolean(),
    details: optionalText(1000),
    declaredOn: isoDate,
  })
  .refine((value) => !value.hasItems || !!value.details, 'errors.people.detailsRequired');
export type DeclarationInput = z.infer<typeof declarationInput>;
