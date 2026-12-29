import { eq } from '@solarhr/db/orm';
import { attendanceDeviceSettings } from '@solarhr/db';
import { AccessDeniedError, ValidationError, type ScopedSession } from '@solarhr/core';
import { attendancePermissions as p } from './permissions';
import { can } from './person';

/*
 * How old a device read may be before a second person confirms it, so a file cannot quietly
 * rewrite a period long past. The company's own number; 45 days until it says otherwise.
 */

export const DEFAULT_CONFIRM_OLDER_THAN_DAYS = 45;

export async function confirmOlderThanDays(s: ScopedSession): Promise<number> {
  const [row] = await s.tx
    .select({ days: attendanceDeviceSettings.confirmOlderThanDays })
    .from(attendanceDeviceSettings)
    .where(eq(attendanceDeviceSettings.orgId, s.actor.orgId));
  return row?.days ?? DEFAULT_CONFIRM_OLDER_THAN_DAYS;
}

export async function deviceSettings(s: ScopedSession): Promise<{ confirmOlderThanDays: number }> {
  if (!can(s, p['attendance.device.read'])) throw new AccessDeniedError();
  return { confirmOlderThanDays: await confirmOlderThanDays(s) };
}

export async function saveDeviceSettings(
  s: ScopedSession,
  input: { confirmOlderThanDays: number },
): Promise<{ confirmOlderThanDays: number }> {
  if (!can(s, p['attendance.device.manage'])) throw new AccessDeniedError();
  const days = input.confirmOlderThanDays;
  if (!Number.isInteger(days) || days < 1 || days > 3650)
    throw new ValidationError('errors.attendance.deviceAge');
  const before = await confirmOlderThanDays(s);
  await s.tx
    .insert(attendanceDeviceSettings)
    .values({ orgId: s.actor.orgId, confirmOlderThanDays: days, createdBy: s.actor.userId })
    .onConflictDoUpdate({
      target: attendanceDeviceSettings.orgId,
      set: { confirmOlderThanDays: days, updatedBy: s.actor.userId },
    });
  await s.audit({
    action: 'attendance.device.settings_saved',
    entityType: 'attendance.device_settings',
    entityId: s.actor.orgId,
    before: { confirmOlderThanDays: before },
    after: { confirmOlderThanDays: days },
  });
  return { confirmOlderThanDays: days };
}
