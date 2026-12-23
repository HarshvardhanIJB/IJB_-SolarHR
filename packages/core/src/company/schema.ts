import { z } from 'zod';

/*
 * What a person may ask for when proposing a change to the company's set-up. The identifiers a
 * proposal carries (PAN, bank account number) are typed here in clear and sealed on the server
 * before anything is stored: the stored request never holds them in clear.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

export const STATE_CODE = /^[A-Z]{2}$/;
export const PINCODE = /^[1-9]\d{5}$/;
export const ENTITY_CODE = /^[A-Z0-9][A-Z0-9-]{0,15}$/;
export const LOCATION_CODE = /^[A-Z0-9][A-Z0-9-]{0,19}$/;
export const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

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

export const registrationInput = z.object({
  kind: z.enum(registrationKinds),
  stateCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(STATE_CODE)
    .nullish()
    .transform((v) => v ?? null),
  registrationNumber: text(40),
  authority: optionalText(120),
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

export const entityFields = {
  legalName: text(200),
  tradeName: optionalText(200),
  cin: optionalText(40),
  /** PAN of the company, typed in clear; sealed before it is stored. */
  pan: z.string().trim().max(20).nullish(),
  addressLine1: text(300),
  addressLine2: optionalText(300),
  city: text(120),
  stateCode,
  pincode,
  registrations: z.array(registrationInput).max(20).optional(),
  salaryBank: bankInput.optional(),
};

export const entityProposalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create'),
    code: z.string().trim().toUpperCase().regex(ENTITY_CODE),
    reason: optionalText(500),
    ...entityFields,
    pan: z.string().trim().min(1).max(20),
  }),
  z.object({
    kind: z.literal('update'),
    entityId: z.uuid(),
    reason: optionalText(500),
    legalName: entityFields.legalName.optional(),
    tradeName: entityFields.tradeName.optional(),
    cin: entityFields.cin.optional(),
    pan: entityFields.pan,
    addressLine1: entityFields.addressLine1.optional(),
    addressLine2: entityFields.addressLine2.optional(),
    city: entityFields.city.optional(),
    stateCode: entityFields.stateCode.optional(),
    pincode: entityFields.pincode.optional(),
    registrations: entityFields.registrations,
    salaryBank: entityFields.salaryBank,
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

const locationFields = {
  name: text(160),
  kind: z.enum(locationKinds),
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
};

export const locationProposalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create'),
    code: z.string().trim().toUpperCase().regex(LOCATION_CODE),
    placeKind: locationFields.kind,
    reason: optionalText(500),
    name: locationFields.name,
    legalEntityId: locationFields.legalEntityId,
    addressLine1: locationFields.addressLine1,
    addressLine2: locationFields.addressLine2,
    city: locationFields.city,
    stateCode: locationFields.stateCode,
    pincode: locationFields.pincode,
  }),
  z.object({
    kind: z.literal('update'),
    locationId: z.uuid(),
    reason: optionalText(500),
    name: locationFields.name.optional(),
    placeKind: locationFields.kind.optional(),
    legalEntityId: locationFields.legalEntityId.optional(),
    addressLine1: locationFields.addressLine1.optional(),
    addressLine2: locationFields.addressLine2.optional(),
    city: locationFields.city.optional(),
    stateCode: locationFields.stateCode.optional(),
    pincode: locationFields.pincode.optional(),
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
