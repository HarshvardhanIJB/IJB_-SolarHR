import { z } from 'zod';
import { getFieldCipher, type ScopedSession } from '@solarhr/core';
import { SEAL } from './constants';

/*
 * The amounts of a declaration as they are sealed in one column: annual paise as strings, rent lines
 * by whole months, an earlier employer's statement and the landlord's PAN.
 */

/** Paise, as digits. The ceiling only guards against a typing slip (₹100 crore). */
export const paise = z
  .string()
  .regex(/^\d{1,12}$/, 'errors.tax.badAmount')
  .transform((v) => String(BigInt(v)));

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const PAN = /^[A-Z]{5}\d{4}[A-Z]$/;

export const rentLineSchema = z.strictObject({
  from: date,
  to: date,
  city: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  monthlyRent: paise,
  landlordName: z.string().trim().max(120).optional(),
  landlordPan: z
    .string()
    .trim()
    .toUpperCase()
    .refine((v) => v === '' || PAN.test(v), 'errors.tax.badPan')
    .optional(),
});

export const declarationDataSchema = z.strictObject({
  claims: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), paise).default({}),
  rent: z.array(rentLineSchema).max(12).default([]),
  homeLoanInterest: paise.optional(),
  previousEmployer: z
    .strictObject({
      name: z.string().trim().min(1).max(120),
      income: paise,
      taxDeducted: paise,
      exemptions: paise.default('0'),
      professionalTax: paise.default('0'),
    })
    .optional(),
  parentsSenior: z.boolean().default(false),
});
export type DeclarationData = z.infer<typeof declarationDataSchema>;
export type DeclarationDataInput = z.input<typeof declarationDataSchema>;

export const emptyData = (): DeclarationData => ({ claims: {}, rent: [], parentsSenior: false });

export async function sealData(s: ScopedSession, data: DeclarationData): Promise<string> {
  return getFieldCipher().encrypt(JSON.stringify(data), {
    orgId: s.actor.orgId,
    purpose: SEAL.data,
  });
}

export async function openData(s: ScopedSession, sealed: string | null): Promise<DeclarationData> {
  if (!sealed) return emptyData();
  const text = await getFieldCipher().decrypt(sealed, { orgId: s.actor.orgId, purpose: SEAL.data });
  return declarationDataSchema.parse(JSON.parse(text));
}
