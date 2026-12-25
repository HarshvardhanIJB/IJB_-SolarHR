import { and, eq } from '@solarhr/db/orm';
import { people, timesheetVersions, timesheetWeeks } from '@solarhr/db';
import { ConflictError, defineApprovalEntity, type ApprovalOutcomeContext } from '@solarhr/core';
import { AUDIT, WEEK_ENTITY } from './constants';
import { datesIn, isClosedWeek, sameCounted } from './pure';
import { say } from './notices';
import { linesOf, lockedDates } from './weeks';

/*
 * What an approval decision does to a week. Approving makes the submitted version the one that
 * counts and supersedes the one before it; a correction may not change the hours of a day whose
 * attendance period has closed since it was sent.
 */

type Outcome = 'approved' | 'sent_back' | 'rejected' | 'draft';

async function settle(context: ApprovalOutcomeContext, outcome: Outcome): Promise<void> {
  const { trusted, request, comment } = context;
  const thisVersion = and(
    eq(timesheetVersions.orgId, trusted.actor.orgId),
    eq(timesheetVersions.id, request.entityId),
  );
  // The week is held before its version, as every write by its person holds it.
  const [of] = await trusted.tx
    .select({ weekId: timesheetVersions.weekId })
    .from(timesheetVersions)
    .where(thisVersion);
  if (!of) throw new ConflictError('errors.timesheets.notWaiting');
  const [week] = await trusted.tx
    .select()
    .from(timesheetWeeks)
    .where(eq(timesheetWeeks.id, of.weekId))
    .for('update');
  const [version] = await trusted.tx
    .select()
    .from(timesheetVersions)
    .where(thisVersion)
    .for('update');
  // A request the maker withdraws after it was sent back finds the version still `sent_back`.
  if (!version || !['submitted', 'sent_back'].includes(version.status)) {
    throw new ConflictError('errors.timesheets.notWaiting');
  }
  if (!week) throw new ConflictError('errors.timesheets.notWaiting');
  // Sent back after the close it could never be sent again: approve or reject only.
  if (outcome === 'sent_back') {
    const dates = datesIn({ from: week.weekStart, to: week.weekEnd });
    if (isClosedWeek(dates, await lockedDates(trusted, week.personId, dates, { hold: true }))) {
      throw new ConflictError('errors.timesheets.closedNoSendBack');
    }
  }
  let status: string = outcome;
  let currentVersion = week.currentVersion;
  let approvedVersion = week.approvedVersion;
  if (outcome === 'approved') {
    const previous = week.approvedVersion;
    if (previous !== null) {
      const [old] = await trusted.tx
        .select()
        .from(timesheetVersions)
        .where(and(eq(timesheetVersions.weekId, week.id), eq(timesheetVersions.version, previous)));
      const before = await linesOf(trusted, old!.id);
      const after = await linesOf(trusted, version.id);
      const dates = datesIn({ from: week.weekStart, to: week.weekEnd });
      for (const date of await lockedDates(trusted, week.personId, dates, { hold: true })) {
        if (!sameCounted(date, before, after)) {
          throw new ConflictError('errors.timesheets.periodClosed');
        }
      }
      await trusted.tx
        .update(timesheetVersions)
        .set({ status: 'superseded' })
        .where(eq(timesheetVersions.id, old!.id));
    }
    approvedVersion = version.version;
  }
  await trusted.tx
    .update(timesheetVersions)
    .set({
      status: outcome,
      decisionComment: comment,
      ...(outcome === 'approved' || outcome === 'rejected' ? { decidedAt: new Date() } : {}),
    })
    .where(eq(timesheetVersions.id, version.id));
  // A refused correction leaves the approved week as it was.
  if (outcome === 'rejected' && week.approvedVersion !== null) {
    status = 'approved';
    currentVersion = week.approvedVersion;
  }
  await trusted.tx
    .update(timesheetWeeks)
    .set({ status, currentVersion, approvedVersion })
    .where(eq(timesheetWeeks.id, week.id));
  // Taken back after attendance closed: it cannot be sent again, and the nightly sweep may have
  // passed that close already. (A withdrawal by the system is that sweep, which says so itself.)
  if (outcome === 'draft' && context.session.actor.userId !== null) {
    const dates = datesIn({ from: week.weekStart, to: week.weekEnd });
    if (isClosedWeek(dates, await lockedDates(trusted, week.personId, dates))) {
      const [person] = await trusted.tx
        .select({ userId: people.userId })
        .from(people)
        .where(eq(people.id, week.personId));
      if (person?.userId) {
        await say(trusted, {
          kind: 'closed',
          personId: week.personId,
          weekStart: week.weekStart,
          userId: person.userId,
          ref: '',
        });
      }
    }
  }
  await trusted.audit({
    action: `timesheets.week.${outcome === 'draft' ? 'withdraw' : outcome}`,
    entityType: AUDIT.week,
    entityId: week.id,
    before: { status: version.status },
    after: { status, version: version.version },
  });
}

export function registerTimesheetApproval(): void {
  defineApprovalEntity({
    entityType: WEEK_ENTITY,
    subject: 'person',
    readPermission: 'timesheets.week.read',
    // A sent-back week whose attendance closed is closed by the reminder job.
    systemWithdrawable: true,
    onApproved: (context) => settle(context, 'approved'),
    onSentBack: (context) => settle(context, 'sent_back'),
    onRejected: (context) => settle(context, 'rejected'),
    onWithdrawn: (context) => settle(context, 'draft'),
  });
}
