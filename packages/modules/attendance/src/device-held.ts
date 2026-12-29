import { and, eq, inArray, isNotNull, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceDeviceLines,
  attendanceDeviceUsers,
  auditLog,
  people,
  users,
} from '@solarhr/db';
import { AccessDeniedError, businessDate, NotFoundError, type ScopedSession } from '@solarhr/core';
import { orgTimeZone } from './compute';
import {
  DEVICE_AUDIT,
  DEVICE_CONFIRMED,
  DEVICE_IMPORT_APPROVAL,
  devicesResource,
  type ConfirmationOutcome,
  type DeviceRow,
} from './devices';
import { attendancePermissions as p } from './permissions';

/*
 * Reads a second person has decided on (WP-63a): those they rejected, which stay out until released,
 * and what came of those they confirmed.
 *
 * A rejection is released by the person who made it, or by another HR administrator: somebody who
 * may manage the device, who did not send the reads and whose own day is not among them.
 */

interface Rejection {
  confirmationId: string;
  rejectedBy: string;
  rejectedAt: Date;
  reads: number;
  deviceUserIds: Set<string>;
  dates: Set<string>;
}

async function rejections(s: ScopedSession, device: DeviceRow): Promise<Rejection[]> {
  const lines = await s.tx
    .select()
    .from(attendanceDeviceLines)
    .where(
      and(
        eq(attendanceDeviceLines.orgId, s.actor.orgId),
        eq(attendanceDeviceLines.deviceId, device.id),
        eq(attendanceDeviceLines.status, 'waiting'),
        isNotNull(attendanceDeviceLines.rejectedAt),
      ),
    );
  const found = new Map<string, Rejection>();
  for (const line of lines) {
    const id = line.confirmationId!;
    const row = found.get(id) ?? {
      confirmationId: id,
      rejectedBy: line.rejectedBy!,
      rejectedAt: line.rejectedAt!,
      reads: 0,
      deviceUserIds: new Set<string>(),
      dates: new Set<string>(),
    };
    row.reads += 1;
    row.deviceUserIds.add(line.deviceUserId);
    row.dates.add(`${line.deviceUserId}|${businessDate(device.timeZone, line.occurredAt)}`);
    found.set(id, row);
  }
  return [...found.values()].sort((a, b) => a.rejectedAt.getTime() - b.rejectedAt.getTime());
}

/** Why the caller may not release a rejection, or null when they may. */
async function releaseRefusal(
  s: ScopedSession,
  device: DeviceRow,
  rejection: Rejection,
): Promise<'errors.attendance.deviceReleaseBy' | 'errors.attendance.deviceReleaseOwn' | null> {
  const me = s.actor.userId!;
  if (rejection.rejectedBy === me) return null;
  if (!(await s.allows(devicesResource, p['attendance.device.manage'], device)))
    return 'errors.attendance.deviceReleaseBy';
  const [request] = await s.tx
    .select({ makerId: approvalRequests.makerId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, DEVICE_IMPORT_APPROVAL),
        eq(approvalRequests.entityId, rejection.confirmationId),
      ),
    );
  // Whoever sent the reads cannot undo their rejection, nor can a person they are about.
  if (request?.makerId === me) return 'errors.attendance.deviceReleaseOwn';
  const [mine] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, me)));
  if (!mine) return null;
  const mappings = await s.tx
    .select()
    .from(attendanceDeviceUsers)
    .where(
      and(
        eq(attendanceDeviceUsers.orgId, s.actor.orgId),
        eq(attendanceDeviceUsers.deviceId, device.id),
        eq(attendanceDeviceUsers.personId, mine.id),
      ),
    );
  const about = [...rejection.dates].some((key) => {
    const [userId, date] = key.split('|') as [string, string];
    return mappings.some(
      (m) =>
        m.deviceUserId === userId &&
        m.effectiveFrom <= date &&
        (m.effectiveTo === null || m.effectiveTo >= date),
    );
  });
  return about ? 'errors.attendance.deviceReleaseOwn' : null;
}

export async function rejectedReads(
  s: ScopedSession,
  deviceId: string,
): Promise<
  { confirmationId: string; by: string; on: string; reads: number; mayRelease: boolean }[]
> {
  const device = await s.get(devicesResource, deviceId);
  const found = await rejections(s, device);
  if (found.length === 0) return [];
  const names = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        eq(users.orgId, s.actor.orgId),
        inArray(
          users.id,
          found.map((x) => x.rejectedBy),
        ),
      ),
    );
  const timeZone = await orgTimeZone(s);
  const out: Awaited<ReturnType<typeof rejectedReads>> = [];
  for (const x of found)
    out.push({
      confirmationId: x.confirmationId,
      by: names.find((n) => n.id === x.rejectedBy)?.name ?? '',
      on: businessDate(timeZone, x.rejectedAt),
      reads: x.reads,
      mayRelease: (await releaseRefusal(s, device, x)) === null,
    });
  return out;
}

export async function releaseRejectedReads(
  s: ScopedSession,
  input: { deviceId: string; confirmationId: string },
): Promise<{ released: number }> {
  const device = await s.get(devicesResource, input.deviceId);
  const rejection = (await rejections(s, device)).find(
    (x) => x.confirmationId === input.confirmationId,
  );
  if (!rejection) throw new NotFoundError();
  const refusal = await releaseRefusal(s, device, rejection);
  if (refusal) throw new AccessDeniedError(refusal);
  await s.tx
    .update(attendanceDeviceLines)
    // Still marked as rejected once: free to be run, and confirmed by a second person when it is.
    .set({ confirmationId: null, rejectedBy: null, rejectedAt: null })
    .where(
      and(
        eq(attendanceDeviceLines.orgId, s.actor.orgId),
        eq(attendanceDeviceLines.deviceId, device.id),
        eq(attendanceDeviceLines.confirmationId, input.confirmationId),
        eq(attendanceDeviceLines.status, 'waiting'),
      ),
    );
  await s.audit({
    action: 'attendance.device.rejection_released',
    entityType: DEVICE_AUDIT.device,
    entityId: device.id,
    metadata: {
      confirmationId: input.confirmationId,
      reads: rejection.reads,
      rejectedBy: rejection.rejectedBy,
    },
  });
  return { released: rejection.reads };
}

/** What came of one confirmation; null while it has not been decided or was not approved. */
export async function confirmationOutcome(
  s: ScopedSession,
  input: { deviceId: string; confirmationId: string },
): Promise<ConfirmationOutcome | null> {
  await s.get(devicesResource, input.deviceId);
  const [row] = await s.tx
    .select({ metadata: auditLog.metadata })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, s.actor.orgId),
        eq(auditLog.action, DEVICE_CONFIRMED),
        sql`${auditLog.metadata} ->> 'confirmationId' = ${input.confirmationId}`,
        sql`${auditLog.metadata} ->> 'deviceId' = ${input.deviceId}`,
      ),
    )
    .limit(1);
  if (!row) return null;
  const m = row.metadata as unknown as ConfirmationOutcome;
  return {
    imported: m.imported,
    waiting: m.waiting,
    repeats: m.repeats,
    skipped: m.skipped,
    unraised: m.unraised,
  };
}
