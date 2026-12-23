import { z } from 'zod';

/*
 * What a person may ask for when proposing a change to the company's set-up. The identifiers a
 * proposal carries (PAN, bank account number) are typed here in clear and sealed on the server
 * before anything is stored: the stored request never holds them in clear.
 *
 * Two shapes of field. A NEW record takes `optionalText`: what is left out is stored as nothing.
 * A CHANGE takes `patchText`: what is left out stays as it is (the key is absent from the parsed
 * input, never turned into a null), a null clears it. Zod 4 runs the transform of a `nullish`
 * field wrapped in `optional` even for an absent key, which would turn "change the city" into
 * "clear the address", so a change never wraps a transform.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));
const patchText = (max: number) => z.string().trim().max(max).nullish();

export const STATE_CODE = /^[A-Z]{2}$/;
export const PINCODE = /^[1-9]\d{5}$/;
export const ENTITY_CODE = /^[A-Z0-9][A-Z0-9-]{0,15}$/;
export const LOCATION_CODE = /^[A-Z0-9][A-Z0-9-]{0,19}$/;
export const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const CIN = /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/;

/** True for a calendar date written YYYY-MM-DD ("2026-02-31" is not one). */
export function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

const date = z.string().refine(isRealDate, { message: 'errors.company.badDate' });

export const registrationKinds = [
  'pf',
  'esi',
  'pt',
  'lwf',
  'gst',
  'tan',
  'shops_establishment',
  'other',
] as const;
export type RegistrationKind = (typeof registrationKinds)[number];

const FORMATS: Partial<Record<RegistrationKind, { pattern: RegExp; code: string }>> = {
  tan: { pattern: /^[A-Z]{4}\d{5}[A-Z]$/, code: 'errors.company.badTan' },
  gst: { pattern: /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, code: 'errors.company.badGstin' },
  pf: { pattern: /^[A-Z]{2}[A-Z0-9]{3}\d{7}(\d{3})?(\d{7})?$/, code: 'errors.company.badPfCode' },
  esi: { pattern: /^(\d{10}|\d{17})$/, code: 'errors.company.badEsiCode' },
};

/** The number as it is stored: capitals, no spaces or dashes where the kind has a fixed format. */
export function normaliseRegistration(kind: RegistrationKind, value: string): string {
  return FORMATS[kind] ? value.replace(/[\s-]/g, '').toUpperCase() : value.trim();
}

export const registrationInput = z
  .object({
    kind: z.enum(registrationKinds),
    stateCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(STATE_CODE)
      .nullish()
      .transform((v) => v ?? null),
    registrationNumber: text(40),
    // Left out, the stored issuing office stays; given as null it is cleared.
    authority: patchText(120),
  })
  .transform((value, ctx) => {
    const registrationNumber = normaliseRegistration(value.kind, value.registrationNumber);
    const format = FORMATS[value.kind];
    if (format && !format.pattern.test(registrationNumber)) {
      ctx.addIssue({ code: 'custom', message: format.code });
      return z.NEVER;
    }
    return { ...value, registrationNumber };
  });
export type RegistrationInput = z.infer<typeof registrationInput>;

export const bankInput = z.object({
  bankName: text(120),
  branch: optionalText(120),
  ifsc: z.string().trim().toUpperCase().regex(IFSC),
  accountName: text(120),
  accountNumber: z.string().trim().min(6).max(24),
});
export type BankInput = z.infer<typeof bankInput>;

const stateCode = z.string().trim().toUpperCase().regex(STATE_CODE);
const pincode = z.string().trim().regex(PINCODE);
const cin = z
  .string()
  .trim()
  .toUpperCase()
  .refine((v) => CIN.test(v), { message: 'errors.company.badCin' });

const entityIdentity = {
  legalName: text(200),
  addressLine1: text(300),
  city: text(120),
  stateCode,
  pincode,
};

export const entityProposalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create'),
    code: z.string().trim().toUpperCase().regex(ENTITY_CODE),
    reason: optionalText(500),
    ...entityIdentity,
    tradeName: optionalText(200),
    cin: z
      .union([z.literal(''), cin])
      .nullish()
      .transform((v) => (v ? v : null)),
    pan: z.string().trim().min(1).max(20),
    addressLine2: optionalText(300),
    registrations: z.array(registrationInput).max(20).optional(),
    salaryBank: bankInput.optional(),
  }),
  z.object({
    kind: z.literal('update'),
    entityId: z.uuid(),
    reason: patchText(500),
    legalName: entityIdentity.legalName.optional(),
    tradeName: patchText(200),
    cin: z.union([z.literal(''), cin]).nullish(),
    pan: z.string().trim().max(20).nullish(),
    addressLine1: entityIdentity.addressLine1.optional(),
    addressLine2: patchText(300),
    city: entityIdentity.city.optional(),
    stateCode: entityIdentity.stateCode.optional(),
    pincode: entityIdentity.pincode.optional(),
    registrations: z.array(registrationInput).max(20).optional(),
    salaryBank: bankInput.optional(),
  }),
  z.object({
    kind: z.literal('close'),
    entityId: z.uuid(),
    reason: optionalText(500),
    /** Last day the entity is in use; today or earlier. */
    closedOn: date,
  }),
  z.object({ kind: z.literal('delete'), entityId: z.uuid(), reason: optionalText(500) }),
]);
export type EntityProposal = z.input<typeof entityProposalSchema>;

export const locationKinds = ['head_office', 'branch', 'project_site'] as const;

export const locationProposalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create'),
    code: z.string().trim().toUpperCase().regex(LOCATION_CODE),
    placeKind: z.enum(locationKinds),
    reason: optionalText(500),
    name: text(160),
    legalEntityId: z.uuid(),
    addressLine1: optionalText(300),
    addressLine2: optionalText(300),
    city: text(120),
    stateCode,
    pincode: z
      .string()
      .trim()
      .regex(PINCODE)
      .nullish()
      .transform((v) => v ?? null),
  }),
  z.object({
    kind: z.literal('update'),
    locationId: z.uuid(),
    reason: patchText(500),
    name: text(160).optional(),
    placeKind: z.enum(locationKinds).optional(),
    legalEntityId: z.uuid().optional(),
    addressLine1: patchText(300),
    addressLine2: patchText(300),
    city: text(120).optional(),
    stateCode: stateCode.optional(),
    pincode: z.string().trim().regex(PINCODE).nullish(),
  }),
  z.object({
    kind: z.literal('close'),
    locationId: z.uuid(),
    reason: optionalText(500),
    closedOn: date,
  }),
  z.object({ kind: z.literal('delete'), locationId: z.uuid(), reason: optionalText(500) }),
]);
export type LocationProposal = z.input<typeof locationProposalSchema>;

/** A document type as a person may describe it: a change keeps every field it leaves out. */
const documentTypeFields = {
  name: text(120),
  allowedMediaTypes: z.array(z.string().max(120)).min(1).max(20),
  maxSizeBytes: z
    .number()
    .int()
    .positive()
    .max(100 * 1024 * 1024),
  expires: z.boolean(),
  reminderLeadDays: z.array(z.number().int().positive().max(3650)).max(10),
  retentionDays: z.number().int().positive().max(36500).nullable(),
  sensitive: z.boolean(),
  readPermission: z.string().max(120).nullable(),
  consentRequired: z.boolean(),
  consentPurpose: z.string().max(300).nullable(),
  consentTextVersion: z.string().max(40).nullable(),
  active: z.boolean(),
};
export const DOCUMENT_TYPE_KEY = /^[a-z][a-z0-9_]{0,59}$/;

export const documentTypeProposalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create'),
    key: z.string().regex(DOCUMENT_TYPE_KEY),
    reason: optionalText(500),
    name: documentTypeFields.name,
    allowedMediaTypes: documentTypeFields.allowedMediaTypes,
    maxSizeBytes: documentTypeFields.maxSizeBytes,
    expires: documentTypeFields.expires.optional(),
    reminderLeadDays: documentTypeFields.reminderLeadDays.optional(),
    retentionDays: documentTypeFields.retentionDays.optional(),
    sensitive: documentTypeFields.sensitive.optional(),
    readPermission: documentTypeFields.readPermission.optional(),
    consentRequired: documentTypeFields.consentRequired.optional(),
    consentPurpose: documentTypeFields.consentPurpose.optional(),
    consentTextVersion: documentTypeFields.consentTextVersion.optional(),
  }),
  z.object({
    kind: z.literal('update'),
    key: z.string().regex(DOCUMENT_TYPE_KEY),
    reason: patchText(500),
    name: documentTypeFields.name.optional(),
    allowedMediaTypes: documentTypeFields.allowedMediaTypes.optional(),
    maxSizeBytes: documentTypeFields.maxSizeBytes.optional(),
    expires: documentTypeFields.expires.optional(),
    reminderLeadDays: documentTypeFields.reminderLeadDays.optional(),
    retentionDays: documentTypeFields.retentionDays.optional(),
    sensitive: documentTypeFields.sensitive.optional(),
    readPermission: documentTypeFields.readPermission.optional(),
    consentRequired: documentTypeFields.consentRequired.optional(),
    consentPurpose: documentTypeFields.consentPurpose.optional(),
    consentTextVersion: documentTypeFields.consentTextVersion.optional(),
    active: documentTypeFields.active.optional(),
  }),
  z.object({
    kind: z.literal('delete'),
    key: z.string().regex(DOCUMENT_TYPE_KEY),
    reason: optionalText(500),
  }),
]);
export type DocumentTypeProposal = z.input<typeof documentTypeProposalSchema>;
