import { eq } from '@solarhr/db/orm';
import { attendanceLocationSettings } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  defineApprovalEntity,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { LOCATION_RETENTION_ENTITY, MAX_LOCATION_RETENTION_DAYS } from './constants';
import { attendancePermissions as p } from './permissions';
import { can } from './person';
import { locationSettingsResource } from './resources';

/*
 * How long positions are kept. A longer period applies at once. A shorter one lets the next sweep
 * delete history for good, so it waits until a second person has approved it.
 */

async function settingsOf(s: ScopedSession) {
  const [row] = await s.tx
    .select({
      id: attendanceLocationSettings.id,
      days: attendanceLocationSettings.retentionDays,
      pending: attendanceLocationSettings.pendingRetentionDays,
    })
    .from(attendanceLocationSettings)
    .where(eq(attendanceLocationSettings.orgId, s.actor.orgId));
  return row ?? null;
}

/** The period in force and any shorter one waiting. Needs the view or the manage permission. */
export async function locationRetention(
  s: ScopedSession,
): Promise<{ retentionDays: number | null; pendingDays: number | null }> {
  if (!can(s, p['attendance.location.view']) && !can(s, p['attendance.location.manage']))
    throw new AccessDeniedError();
  const row = await settingsOf(s);
  return { retentionDays: row?.days ?? null, pendingDays: row?.pending ?? null };
}

/**
 * Sets how long positions are kept. A shorter period is sent for approval and changes nothing
 * until then. A new period asks everyone to accept the notice again before more is stored.
 */
export async function saveLocationRetention(
  s: ScopedSession,
  input: { retentionDays: number },
): Promise<{ awaitingApproval: boolean }> {
  if (!can(s, p['attendance.location.manage'])) throw new AccessDeniedError();
  const days = input.retentionDays;
  if (!Number.isInteger(days) || days < 1 || days > MAX_LOCATION_RETENTION_DAYS)
    throw new ValidationError('errors.attendance.badRetention');
  const row = await settingsOf(s);
  if (!row) {
    // The first period: there is no history a period has been keeping.
    await s.create(locationSettingsResource, { retentionDays: days });
    return { awaitingApproval: false };
  }
  if (row.pending !== null) throw new ConflictError('errors.attendance.retentionPending');
  if (days === row.days) return { awaitingApproval: false };
  if (days > row.days) {
    await s.update(locationSettingsResource, row.id, { retentionDays: days });
    return { awaitingApproval: false };
  }
  await s.update(locationSettingsResource, row.id, { pendingRetentionDays: days });
  await submitForApproval(s, {
    entityType: LOCATION_RETENTION_ENTITY,
    entityId: row.id,
    makerId: s.actor.userId!,
    title: `Keep location records for ${days} days instead of ${row.days}`,
    facts: {},
  });
  return { awaitingApproval: true };
}

async function dropPending(trusted: ScopedSession, id: string): Promise<void> {
  await trusted.update(locationSettingsResource, id, { pendingRetentionDays: null });
}

/** Declares the approval entity once, at import. */
export function registerLocationRetentionApproval(): void {
  defineApprovalEntity({
    entityType: LOCATION_RETENTION_ENTITY,
    subject: 'none',
    noSubjectReason: 'A retention period applies to the whole company, not to one person.',
    readPermission: p['attendance.location.manage'],
    onApproved: async ({ trusted, request }) => {
      const row = await settingsOf(trusted);
      if (!row || row.id !== request.entityId || row.pending === null)
        throw new ValidationError('errors.attendance.notFound');
      await trusted.update(locationSettingsResource, row.id, {
        retentionDays: row.pending,
        pendingRetentionDays: null,
      });
    },
    onRejected: ({ trusted, request }) => dropPending(trusted, request.entityId),
    onWithdrawn: ({ trusted, request }) => dropPending(trusted, request.entityId),
  });
}
