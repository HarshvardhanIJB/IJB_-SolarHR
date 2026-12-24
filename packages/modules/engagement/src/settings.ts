import { eq } from '@solarhr/db/orm';
import { engagementSettings, type GradeBand, type TenureBand } from '@solarhr/db';
import { ValidationError, type ScopedSession } from '@solarhr/core';
import { z } from 'zod';
import { requirePermission } from './context';

/** The smallest group an organisation may set: below this, "anonymous" would not be true. */
export const MIN_GROUP_FLOOR = 3;

export interface EngagementSettings {
  minGroupSize: number;
  tenureBands: TenureBand[];
  gradeBands: GradeBand[];
  reminderEveryDays: number;
}

export const DEFAULT_SETTINGS: EngagementSettings = {
  minGroupSize: 5,
  tenureBands: [
    { label: 'Under 1 year', minMonths: 0 },
    { label: '1 to 3 years', minMonths: 12 },
    { label: '3 to 5 years', minMonths: 36 },
    { label: '5 years or more', minMonths: 60 },
  ],
  gradeBands: [
    { label: 'Leadership', maxRank: 2 },
    { label: 'Managers', maxRank: 5 },
    { label: 'Team', maxRank: 1000 },
  ],
  reminderEveryDays: 3,
};

export async function loadSettings(s: ScopedSession): Promise<EngagementSettings> {
  const [row] = await s.tx
    .select()
    .from(engagementSettings)
    .where(eq(engagementSettings.orgId, s.actor.orgId));
  return row
    ? {
        minGroupSize: row.minGroupSize,
        tenureBands: row.tenureBands,
        gradeBands: row.gradeBands,
        reminderEveryDays: row.reminderEveryDays,
      }
    : DEFAULT_SETTINGS;
}

export const settingsInput = z.strictObject({
  minGroupSize: z.number().int().min(MIN_GROUP_FLOOR).max(100),
  reminderEveryDays: z.number().int().min(1).max(30),
});

export async function getSettings(s: ScopedSession): Promise<EngagementSettings> {
  requirePermission(s.actor, 'engagement.settings.manage');
  return loadSettings(s);
}

/** A survey already published keeps the minimum it was published with. */
export async function saveSettings(
  s: ScopedSession,
  raw: z.input<typeof settingsInput>,
): Promise<EngagementSettings> {
  requirePermission(s.actor, 'engagement.settings.manage');
  const parsed = settingsInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.engagement.settings');
  const before = await loadSettings(s);
  const next = { ...before, ...parsed.data };
  await s.tx
    .insert(engagementSettings)
    .values({ orgId: s.actor.orgId, ...next, updatedBy: s.actor.userId })
    .onConflictDoUpdate({
      target: engagementSettings.orgId,
      set: { ...next, updatedBy: s.actor.userId, updatedAt: new Date() },
    });
  await s.audit({
    action: 'engagement.settings.save',
    entityType: 'engagement.settings',
    entityId: s.actor.orgId,
    before: { minGroupSize: before.minGroupSize, reminderEveryDays: before.reminderEveryDays },
    after: parsed.data,
  });
  return next;
}
