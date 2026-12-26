import { ConflictError, getFieldCipher, type ScopedSession } from '@solarhr/core';
import type { OpeningMonth } from '@solarhr/module-payroll-run';
import { fromJson, toJson } from '@solarhr/payroll';
import { z } from 'zod';
import { SEAL } from './constants';

/*
 * The month rows of one record, as they are sealed. Money is bigint paise; the JSON is the
 * engine's bigint-safe one.
 */

const amount = z.bigint().nonnegative();
const monthSchema = z.strictObject({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  taxableSalary: amount,
  tds: amount,
  professionalTax: amount,
  basicSalary: amount,
  hraReceived: amount,
  gross: amount,
  bonusWage: amount,
  paidDays: z.string().regex(/^\d{1,2}(\.\d{1,3})?$/),
  regime: z.enum(['new', 'old']),
  esiCovered: z.boolean(),
});
const dataSchema = z.strictObject({
  format: z.literal('solarhr.opening-pay/1'),
  months: z.array(monthSchema).min(1).max(12),
});

export async function sealMonths(
  s: ScopedSession,
  months: readonly OpeningMonth[],
): Promise<string> {
  const data = dataSchema.parse({
    format: 'solarhr.opening-pay/1',
    months: [...months].sort((a, b) => (a.month < b.month ? -1 : 1)),
  });
  return getFieldCipher().encrypt(toJson(data), { orgId: s.actor.orgId, purpose: SEAL });
}

export async function unsealMonths(s: ScopedSession, sealed: string): Promise<OpeningMonth[]> {
  try {
    const text = await getFieldCipher().decrypt(sealed, { orgId: s.actor.orgId, purpose: SEAL });
    return dataSchema.parse(fromJson(text)).months;
  } catch {
    // A parser's error quotes what it was reading, which here is someone's pay: none of it goes on.
    throw new ConflictError('errors.openingPay.unreadable');
  }
}
