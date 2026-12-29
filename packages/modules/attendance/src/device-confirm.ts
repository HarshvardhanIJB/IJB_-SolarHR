import { and, eq } from '@solarhr/db/orm';
import {
  attendanceDeviceImports,
  attendanceDeviceLines,
  attendanceDevices,
  attendanceDeviceUsers,
} from '@solarhr/db';
import {
  businessDate,
  defineApprovalEntity,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { assertPlanAsShown, confirmReads } from './device-import';
import { DEVICE_IMPORT_APPROVAL } from './devices';
import { attendancePermissions as p } from './permissions';

/*
 * A second person for device reads (WP-63a). Attendance brought in from a file is a change nobody
 * signed for, so the importer's own reads, and any import that would change a day already worked
 * out, wait for another holder of the import right. The reads wait as kept lines naming the import
 * that asked; approving takes them, refusing releases them.
 */

async function importOf(s: ScopedSession, importId: string) {
  const [row] = await s.tx
    .select()
    .from(attendanceDeviceImports)
    .where(
      and(
        eq(attendanceDeviceImports.orgId, s.actor.orgId),
        eq(attendanceDeviceImports.id, importId),
      ),
    );
  if (!row) throw new NotFoundError();
  return row;
}

const awaiting = (s: ScopedSession, importId: string) =>
  and(
    eq(attendanceDeviceLines.orgId, s.actor.orgId),
    eq(attendanceDeviceLines.confirmImportId, importId),
    eq(attendanceDeviceLines.status, 'waiting'),
  );

/** Whose attendance the waiting reads are: none of them may confirm it. */
async function peopleAwaiting(s: ScopedSession, importId: string): Promise<string[]> {
  const lines = await s.tx
    .select({
      deviceId: attendanceDeviceLines.deviceId,
      deviceUserId: attendanceDeviceLines.deviceUserId,
      at: attendanceDeviceLines.occurredAt,
      timeZone: attendanceDevices.timeZone,
    })
    .from(attendanceDeviceLines)
    .innerJoin(attendanceDevices, eq(attendanceDevices.id, attendanceDeviceLines.deviceId))
    .where(awaiting(s, importId));
  if (lines.length === 0) return [];
  const mappings = await s.tx
    .select()
    .from(attendanceDeviceUsers)
    .where(
      and(
        eq(attendanceDeviceUsers.orgId, s.actor.orgId),
        eq(attendanceDeviceUsers.deviceId, lines[0]!.deviceId),
      ),
    );
  const found = new Set<string>();
  for (const line of lines) {
    const date = businessDate(line.timeZone, line.at);
    const mapping = mappings.find(
      (m) =>
        m.deviceUserId === line.deviceUserId &&
        m.effectiveFrom <= date &&
        (m.effectiveTo === null || m.effectiveTo >= date),
    );
    if (mapping) found.add(mapping.personId);
  }
  return [...found];
}

const release = async (s: ScopedSession, importId: string): Promise<void> => {
  await s.tx
    .update(attendanceDeviceLines)
    .set({ confirmImportId: null, waitingReason: 'rejected' })
    .where(awaiting(s, importId));
};

/** Declares the approval entity once, at import. */
export function registerDeviceImportApproval(): void {
  defineApprovalEntity({
    entityType: DEVICE_IMPORT_APPROVAL,
    // Some requests are one person's reads and some a whole site's: the people are named live.
    subject: 'optional',
    currentSubjects: (s, request) => peopleAwaiting(s, request.entityId),
    readPermission: p['attendance.device.import'],
    beforeApprove: async ({ session, request }) => {
      const imported = await importOf(session, request.entityId);
      await assertPlanAsShown(session, { deviceId: imported.deviceId, importId: imported.id });
    },
    onApproved: async ({ session, request }) => {
      const imported = await importOf(session, request.entityId);
      await confirmReads(session, {
        deviceId: imported.deviceId,
        importId: imported.id,
        maker: imported.importedBy,
      });
    },
    onRejected: ({ trusted, request }) => release(trusted, request.entityId),
    onSentBack: ({ trusted, request }) => release(trusted, request.entityId),
    onWithdrawn: ({ trusted, request }) => release(trusted, request.entityId),
    onResubmitted: () => {
      // The reads were released when it was sent back: the file, or the waiting reads, go again.
      throw new ValidationError('errors.attendance.deviceResubmit');
    },
  });
}
