import { notify, type ScopedSession } from '@solarhr/core';
import { timesheetReminders } from '@solarhr/db';
import { AUDIT } from './constants';
import { timesheetEvents } from './events';

/*
 * A thing said about a week, once: one row per thing keeps a second run, or a second path to the
 * same news, from saying it again.
 */

export type Kind = 'not_submitted' | 'waiting' | 'closed';

export interface Task {
  kind: Kind;
  personId: string;
  weekStart: string;
  userId: string | null;
  /** Tells two messages about one week apart (a waiting week sent again). */
  ref: string;
  /** A sent-back request to close, for a week attendance has closed. */
  withdraw?: { requestId: string; weekId: string };
}

export async function say(s: ScopedSession, task: Task & { userId: string }): Promise<boolean> {
  const inserted = await s.tx
    .insert(timesheetReminders)
    .values({
      orgId: s.actor.orgId,
      kind: task.kind,
      personId: task.personId,
      weekStart: task.weekStart,
      recipientUserId: task.userId,
      ref: task.ref,
    })
    .onConflictDoNothing()
    .returning({ id: timesheetReminders.id });
  if (!inserted[0]) return false;
  await notify(s, {
    event: {
      not_submitted: timesheetEvents.missing,
      waiting: timesheetEvents.waiting,
      closed: timesheetEvents.closed,
    }[task.kind],
    recipients: [task.userId],
    vars: { weekLabel: task.weekStart },
    link: { path: task.kind === 'waiting' ? '/staff/timesheets/approvals' : '/staff/timesheets' },
  });
  await s.audit({
    action: 'timesheets.reminder.sent',
    entityType: AUDIT.reminder,
    entityId: inserted[0].id,
    metadata: { kind: task.kind, weekStart: task.weekStart },
  });
  return true;
}
