import { and, eq, isNotNull, lte, or } from '@solarhr/db/orm';
import {
  approvalAssignments,
  orgs,
  people,
  timesheetReminders,
  timesheetVersions,
  timesheetWeeks,
  type Database,
} from '@solarhr/db';
import { notify, systemActor, withScope, type ScopedSession } from '@solarhr/core';
import { AUDIT } from './constants';
import { loadDays, orgSettings, today as orgToday } from './context';
import { timesheetEvents } from './events';
import { addDays, availableMinutes, weekRange } from './pure';

/*
 * The reminder job. Once a week has been over for the set number of days, those who were asked and
 * have not sent it are told; a week that has waited the set number of days is told to whoever holds
 * it. One row per thing said makes a second run add nothing.
 */

export interface ReminderResult {
  orgs: number;
  notSubmitted: number;
  waiting: number;
  errors: number;
}

async function say(
  s: ScopedSession,
  kind: 'not_submitted' | 'waiting',
  personId: string,
  weekStart: string,
  userId: string,
): Promise<boolean> {
  const inserted = await s.tx
    .insert(timesheetReminders)
    .values({ orgId: s.actor.orgId, kind, personId, weekStart, recipientUserId: userId })
    .onConflictDoNothing()
    .returning({ id: timesheetReminders.id });
  if (!inserted[0]) return false;
  await notify(s, {
    event: kind === 'waiting' ? timesheetEvents.waiting : timesheetEvents.missing,
    recipients: [userId],
    vars: { weekLabel: weekStart },
    link: { path: kind === 'waiting' ? '/staff/timesheets/approvals' : '/staff/timesheets' },
  });
  await s.audit({
    action: 'timesheets.reminder.sent',
    entityType: AUDIT.reminder,
    entityId: inserted[0].id,
    metadata: { kind, weekStart },
  });
  return true;
}

async function missing(s: ScopedSession, at: Date): Promise<number> {
  const settings = await orgSettings(s);
  const today = await orgToday(s, at);
  const current = weekRange(today, settings.weekStartDay);
  let week = weekRange(addDays(current.from, -1), settings.weekStartDay);
  if (today <= addDays(week.to, settings.remindAfterDays)) {
    week = weekRange(addDays(week.from, -1), settings.weekStartDay);
  }
  const staff = await s.tx
    .select({ id: people.id, userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.active, true)));
  const withLogin = staff.filter((x) => x.userId);
  const days = await loadDays(
    s,
    withLogin.map((x) => x.id),
    week,
  );
  const sent = await s.tx
    .select({ personId: timesheetWeeks.personId })
    .from(timesheetWeeks)
    .where(
      and(
        eq(timesheetWeeks.orgId, s.actor.orgId),
        eq(timesheetWeeks.weekStart, week.from),
        // Sent and waiting, or approved once (a correction under way changes nothing here).
        or(eq(timesheetWeeks.status, 'submitted'), isNotNull(timesheetWeeks.approvedVersion)),
      ),
    );
  const done = new Set(sent.map((x) => x.personId));
  let count = 0;
  for (const person of withLogin) {
    // Nobody is chased for a week of leave or holidays.
    const due = (days.get(person.id) ?? []).some((d) => d.asked && availableMinutes(d) > 0);
    if (!due || done.has(person.id)) continue;
    if (await say(s, 'not_submitted', person.id, week.from, person.userId!)) count += 1;
  }
  return count;
}

async function waiting(s: ScopedSession, at: Date): Promise<number> {
  const settings = await orgSettings(s);
  const today = await orgToday(s, at);
  const rows = await s.tx
    .select({ version: timesheetVersions, week: timesheetWeeks })
    .from(timesheetVersions)
    .innerJoin(timesheetWeeks, eq(timesheetWeeks.id, timesheetVersions.weekId))
    .where(
      and(
        eq(timesheetVersions.orgId, s.actor.orgId),
        eq(timesheetVersions.status, 'submitted'),
        lte(timesheetVersions.submittedOn, addDays(today, -settings.remindApproverAfterDays)),
      ),
    );
  let count = 0;
  for (const { version, week } of rows) {
    if (!version.approvalRequestId) continue;
    const holders = await s.tx
      .select({ userId: approvalAssignments.approverId })
      .from(approvalAssignments)
      .where(
        and(
          eq(approvalAssignments.orgId, s.actor.orgId),
          eq(approvalAssignments.requestId, version.approvalRequestId),
          eq(approvalAssignments.status, 'pending'),
        ),
      );
    for (const userId of new Set(holders.map((h) => h.userId))) {
      if (await say(s, 'waiting', week.personId, week.weekStart, userId)) count += 1;
    }
  }
  return count;
}

/** Sends the reminders due now, one organisation at a time. Reports counts, never names. */
export async function runTimesheetReminders(
  db: Database,
  options: { now: Date },
): Promise<ReminderResult> {
  const result: ReminderResult = { orgs: 0, notSubmitted: 0, waiting: 0, errors: 0 };
  for (const org of await db.select({ id: orgs.id }).from(orgs)) {
    result.orgs += 1;
    try {
      await withScope(db, systemActor(org.id), async (s) => {
        result.notSubmitted += await missing(s, options.now);
        result.waiting += await waiting(s, options.now);
      });
    } catch {
      result.errors += 1;
    }
  }
  return result;
}
