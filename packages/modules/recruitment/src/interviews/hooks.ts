import { and, eq, isNull } from '@solarhr/db/orm';
import {
  applications,
  interviewPanel,
  interviews,
  interviewEvents as eventRows,
  jobOpenings,
} from '@solarhr/db';
import { registerStageChangeHook, type StageChange } from '../pipeline/hooks';
import { interviewEvents } from './events';
import { interviewPath, inviteAttachment, staffInvite, withdrawCandidateInvite } from './service';
import { notifyQuietly } from './shared';
import { describeInstant } from './time';
import type { ScopedSession } from '@solarhr/core';

/*
 * When an application is rejected or withdrawn, its scheduled interviews no longer make sense:
 * they are cancelled (same UID, higher sequence, so calendars drop them) and the panel is told.
 * A candidate who was sent an invitation is sent the cancellation; the rejection or withdrawal
 * message itself is not sent here.
 */
async function cancelOpenInterviews(s: ScopedSession, change: StageChange): Promise<void> {
  if (change.to.kind !== 'rejected' && change.to.kind !== 'withdrawn') return;
  const orgId = s.actor.orgId;
  const open = await s.tx
    .select()
    .from(interviews)
    .where(
      and(
        eq(interviews.orgId, orgId),
        eq(interviews.applicationId, change.application.id),
        eq(interviews.status, 'scheduled'),
      ),
    )
    .for('update');
  for (const row of open) {
    await s.tx
      .update(interviews)
      .set({
        status: 'cancelled',
        cancelReason: `Application ${change.to.kind}`,
        sequence: row.sequence + 1,
      })
      .where(eq(interviews.id, row.id));
    await s.tx.insert(eventRows).values({
      orgId,
      interviewId: row.id,
      applicationId: row.applicationId,
      kind: 'cancelled',
      actorUserId: s.actor.userId,
      detail: { reason: `application_${change.to.kind}`, sequence: row.sequence + 1 },
    });
    await s.audit({
      action: 'recruitment.interview.cancel',
      entityType: 'recruitment.interview',
      entityId: row.id,
      before: { status: 'scheduled', sequence: row.sequence },
      after: {
        status: 'cancelled',
        sequence: row.sequence + 1,
        reason: `application_${change.to.kind}`,
      },
    });
    const panel = await s.tx
      .select({ userId: interviewPanel.userId })
      .from(interviewPanel)
      .where(and(eq(interviewPanel.interviewId, row.id), isNull(interviewPanel.removedAt)));
    const when = describeInstant(row.startsAt, row.timeZone);
    /** The entry as it now stands: the same event, one version on, cancelled. */
    const gone = { ...row, status: 'cancelled', sequence: row.sequence + 1 };
    const [app] = await s.tx
      .select({ name: applications.fullName, title: jobOpenings.publicTitle })
      .from(applications)
      .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
      .where(eq(applications.id, row.applicationId));
    await notifyQuietly(
      s,
      interviewEvents.cancelled,
      panel.map((m) => m.userId),
      {
        candidateName: app?.name ?? '',
        roundName: row.roundName,
        when: `${when.date}, ${when.time} ${when.zone}`,
        openingTitle: app?.title ?? '',
      },
      interviewPath(row.id),
      inviteAttachment(await staffInvite(s, gone)),
    );
    await withdrawCandidateInvite(s, gone);
  }
}

let registered = false;

export function registerInterviewHooks(): void {
  if (registered) return;
  registered = true;
  registerStageChangeHook(cancelOpenInterviews);
}
