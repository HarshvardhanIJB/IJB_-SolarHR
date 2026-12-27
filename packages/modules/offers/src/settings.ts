import { z } from 'zod';
import { eq } from '@solarhr/db/orm';
import { offerSettings } from '@solarhr/db';
import { ValidationError, type ScopedSession } from '@solarhr/core';
import { AUDIT, offersPermissions as p } from './permissions';
import { requirePermission, requireStaff } from './context';
import { getSettings } from './proposals';

export const settingsInput = z.strictObject({
  validityDays: z.number().int().min(1).max(90),
  /** The longest any one offer may be given; null takes only the system's own limit of 90. */
  maxValidityDays: z.number().int().min(1).max(90).nullish(),
  /** Days before the validity date on which a reminder goes. */
  reminderDays: z.array(z.number().int().min(0).max(60)).max(5),
});
export type SettingsInput = z.input<typeof settingsInput>;

export async function readOfferSettings(s: ScopedSession) {
  requirePermission(s, p['offers.offer.read']);
  return getSettings(s);
}

/** Changes how long offers stay open and when reminders go (data; the sweep reads it each run). */
export async function updateOfferSettings(s: ScopedSession, raw: SettingsInput) {
  const userId = requireStaff(s);
  requirePermission(s, p['offers.settings.manage']);
  const parsed = settingsInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.offers.invalidSettings');
  const days = [...new Set(parsed.data.reminderDays)].sort((a, b) => b - a);
  if (days.some((d) => d >= parsed.data.validityDays))
    throw new ValidationError('errors.offers.invalidSettings');
  const before = await getSettings(s);
  // Left out, the maximum stays as it was; it can never be under the usual validity.
  const maxValidityDays =
    parsed.data.maxValidityDays === undefined
      ? (before?.maxValidityDays ?? null)
      : parsed.data.maxValidityDays;
  if (maxValidityDays !== null && maxValidityDays < parsed.data.validityDays)
    throw new ValidationError('errors.offers.invalidSettings');
  if (before) {
    await s.tx
      .update(offerSettings)
      .set({
        validityDays: parsed.data.validityDays,
        maxValidityDays,
        reminderDays: days,
        updatedBy: userId,
      })
      .where(eq(offerSettings.orgId, s.actor.orgId));
  } else {
    await s.tx.insert(offerSettings).values({
      orgId: s.actor.orgId,
      validityDays: parsed.data.validityDays,
      maxValidityDays,
      reminderDays: days,
      createdBy: userId,
      updatedBy: userId,
    });
  }
  await s.audit({
    action: 'offers.settings.update',
    entityType: AUDIT.settings,
    entityId: s.actor.orgId,
    before: before ?? null,
    after: { validityDays: parsed.data.validityDays, maxValidityDays, reminderDays: days },
  });
  return { validityDays: parsed.data.validityDays, maxValidityDays, reminderDays: days };
}
