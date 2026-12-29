import { and, eq, sql } from '@solarhr/db/orm';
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
  type ApprovalFacts,
  type ScopedSession,
} from '@solarhr/core';
import { now as clockNow } from './clock';
import { assertPlanAsShown, confirmReads } from './device-import';
import { DEVICE_IMPORT_APPROVAL } from './devices';
import { attendancePermissions as p } from './permissions';

/*
 * A second person for device reads (WP-63a). Attendance brought in from a file is a change nobody
 * signed for, so the importer's own reads, and any import that would change a day already worked
 * out, wait for another holder of the import right. The reads wait as kept lines naming the request
 * that asked (one for the site's reads, one for each possible approver's own); approving takes them,
 * rejecting keeps them out until they are released, and sending back or withdrawing frees them.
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

const awaiting = (s: ScopedSession, confirmationId: string) =>
  and(
    eq(attendanceDeviceLines.orgId, s.actor.orgId),
    eq(attendanceDeviceLines.confirmationId, confirmationId),
    eq(attendanceDeviceLines.status, 'waiting'),
  );

/** The import a request is about: its own id for the site's reads, named in the facts otherwise. */
const importIdOf = (request: { entityId: string }, facts: ApprovalFacts): string =>
  typeof facts.importId === 'string' ? facts.importId : request.entityId;

/** Whose attendance the waiting reads are: none of them may confirm it. */
async function peopleAwaiting(s: ScopedSession, confirmationId: string): Promise<string[]> {
  const lines = await s.tx
    .select({
      deviceId: attendanceDeviceLines.deviceId,
      deviceUserId: attendanceDeviceLines.deviceUserId,
      at: attendanceDeviceLines.occurredAt,
      timeZone: attendanceDevices.timeZone,
    })
    .from(attendanceDeviceLines)
    .innerJoin(attendanceDevices, eq(attendanceDevices.id, attendanceDeviceLines.deviceId))
    .where(awaiting(s, confirmationId));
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

/**
 * Sent back or withdrawn: the reads are free to be run again. A read that was the sender's own, or
 * had been rejected before, keeps saying so: whoever runs it, a second person still confirms it.
 */
const release = async (s: ScopedSession, confirmationId: string): Promise<void> => {
  await s.tx
    .update(attendanceDeviceLines)
    .set({
      confirmationId: null,
      waitingReason: sql`case when ${attendanceDeviceLines.waitingReason} in ('own', 'rejected')
                              then ${attendanceDeviceLines.waitingReason} end`,
    })
    .where(awaiting(s, confirmationId));
};

/** Rejected: no import takes them until someone releases them (releaseRejectedReads). */
const refuse = async (s: ScopedSession, confirmationId: string, by: string): Promise<void> => {
  await s.tx
    .update(attendanceDeviceLines)
    .set({ waitingReason: 'rejected', rejectedBy: by, rejectedAt: clockNow() })
    .where(awaiting(s, confirmationId));
};

/** Declares the approval entity once, at import. */
export function registerDeviceImportApproval(): void {
  defineApprovalEntity({
    entityType: DEVICE_IMPORT_APPROVAL,
    // Some requests are one person's reads and some a whole site's: the people are named live.
    subject: 'optional',
    currentSubjects: (s, request) => peopleAwaiting(s, request.entityId),
    readPermission: p['attendance.device.import'],
    beforeApprove: async ({ session, request, facts }) => {
      const imported = await importOf(session, importIdOf(request, facts));
      await assertPlanAsShown(session, {
        deviceId: imported.deviceId,
        confirmationId: request.entityId,
      });
    },
    onApproved: async ({ session, request, facts }) => {
      const imported = await importOf(session, importIdOf(request, facts));
      await confirmReads(session, {
        deviceId: imported.deviceId,
        importId: imported.id,
        confirmationId: request.entityId,
        maker: imported.importedBy,
      });
    },
    onRejected: ({ session, trusted, request }) =>
      refuse(trusted, request.entityId, session.actor.userId!),
    onSentBack: ({ trusted, request }) => release(trusted, request.entityId),
    onWithdrawn: ({ trusted, request }) => release(trusted, request.entityId),
    onResubmitted: () => {
      // The reads were released when it was sent back: the file, or the waiting reads, go again.
      throw new ValidationError('errors.attendance.deviceResubmit');
    },
  });
}
