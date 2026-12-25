import { and, eq, inArray, isNotNull, lte, or, sql } from '@solarhr/db/orm';
import {
  approvalAssignments,
  orgs,
  people,
  periodClosePeriods,
  timesheetReminders,
  timesheetSettings,
  timesheetVersions,
  timesheetWeeks,
  type Database,
} from '@solarhr/db';
import { systemActor, withScope, withdrawRequestAsSystem, type ScopedSession } from '@solarhr/core';
import { closedDatesOf } from '@solarhr/module-period-close';
import { AUDIT } from './constants';
import { say, type Task } from './notices';
import { loadDays, orgSettings, today as orgToday } from './context';
import { addDays, availableMinutes, datesIn, isClosedWeek, weekRange } from './pure';

/*
 * The reminder job. Once a week has been over for the set number of days, those who were asked and
 * have not sent it are told; a week that has waited the set number of days is told to whoever holds
 * it; a week that attendance closed unsent is told to its person once, and a request still open on
 * it is closed. One row per thing said makes a second run add nothing. What is due is read first;
 * each message is then sent in a transaction of its own, so one failure undoes nothing else.
 */

export interface ReminderResult {
  orgs: number;
  notSubmitted: number;
  /** Unsent weeks that attendance has since closed. */
  closed: number;
  waiting: number;
  errors: number;
  /** Which messages failed, as `kind:weekStart:personId` (ids only). */
  failed: string[];
}

/** Those asked for the last finished week who have not sent it. */
async function missing(s: ScopedSession, at: Date): Promise<Task[]> {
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
  const ids = withLogin.map((x) => x.id);
  const days = await loadDays(s, ids, week);
  const closed = await closedDatesOf(s, { personIds: ids, from: week.from, to: week.to });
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
  const dates = datesIn(week);
  return withLogin.flatMap((person): Task[] => {
    // Nobody is chased for a week of leave or holidays, nor for one that is closed.
    const due = (days.get(person.id) ?? []).some((d) => d.asked && availableMinutes(d) > 0);
    if (!due || done.has(person.id)) return [];
    if (isClosedWeek(dates, closed.get(person.id) ?? new Set())) return [];
    return [
      {
        kind: 'not_submitted',
        personId: person.id,
        weekStart: week.from,
        userId: person.userId,
        ref: '',
      },
    ];
  });
}

/** Weeks that have waited long enough, for whoever holds each now. */
async function waiting(s: ScopedSession, at: Date): Promise<Task[]> {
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
  const requestIds = rows.flatMap((r) =>
    r.version.approvalRequestId ? [r.version.approvalRequestId] : [],
  );
  if (requestIds.length === 0) return [];
  const holders = await s.tx
    .select({ requestId: approvalAssignments.requestId, userId: approvalAssignments.approverId })
    .from(approvalAssignments)
    .where(
      and(
        eq(approvalAssignments.orgId, s.actor.orgId),
        inArray(approvalAssignments.requestId, requestIds),
        eq(approvalAssignments.status, 'pending'),
      ),
    );
  return rows.flatMap(({ version, week }) =>
    [
      ...new Set(
        holders.filter((h) => h.requestId === version.approvalRequestId).map((h) => h.userId),
      ),
    ].map((userId): Task => ({
      kind: 'waiting',
      personId: week.personId,
      weekStart: week.weekStart,
      userId,
      ref: `${version.version}:${version.submittedAt?.toISOString() ?? ''}`,
    })),
  );
}

/*
 * Draft and sent-back weeks that attendance has closed altogether and that are not dealt with yet:
 * a sent-back week still has its request open, a draft has not told its person. A task that failed
 * is therefore still here the next night, however long ago its period closed, and a week dealt with
 * drops out, so the nightly work does not grow with old weeks.
 */
async function closeOut(s: ScopedSession): Promise<Task[]> {
  const rows = await s.tx
    .select({ week: timesheetWeeks, version: timesheetVersions, userId: people.userId })
    .from(timesheetWeeks)
    .innerJoin(
      timesheetVersions,
      and(
        eq(timesheetVersions.weekId, timesheetWeeks.id),
        eq(timesheetVersions.version, timesheetWeeks.currentVersion),
      ),
    )
    .innerJoin(people, eq(people.id, timesheetWeeks.personId))
    .where(
      and(
        eq(timesheetWeeks.orgId, s.actor.orgId),
        inArray(timesheetWeeks.status, ['draft', 'sent_back']),
        or(
          eq(timesheetWeeks.status, 'sent_back'),
          and(
            // Without a login there is nobody to tell.
            isNotNull(people.userId),
            sql`not exists (select 1 from ${timesheetReminders} where ${and(
              eq(timesheetReminders.orgId, timesheetWeeks.orgId),
              eq(timesheetReminders.kind, 'closed'),
              eq(timesheetReminders.personId, timesheetWeeks.personId),
              eq(timesheetReminders.weekStart, timesheetWeeks.weekStart),
            )})`,
          ),
        ),
        sql`exists (select 1 from ${periodClosePeriods} where ${and(
          eq(periodClosePeriods.orgId, timesheetWeeks.orgId),
          eq(periodClosePeriods.status, 'closed'),
          lte(periodClosePeriods.fromDate, timesheetWeeks.weekEnd),
          sql`${periodClosePeriods.toDate} >= ${timesheetWeeks.weekStart}`,
        )})`,
      ),
    );
  if (rows.length === 0) return [];
  const closed = await closedDatesOf(s, {
    personIds: [...new Set(rows.map((r) => r.week.personId))],
    from: rows.map((r) => r.week.weekStart).sort()[0]!,
    to: rows
      .map((r) => r.week.weekEnd)
      .sort()
      .at(-1)!,
  });
  return rows.flatMap(({ week, version, userId }): Task[] => {
    const dates = datesIn({ from: week.weekStart, to: week.weekEnd });
    if (!isClosedWeek(dates, closed.get(week.personId) ?? new Set())) return [];
    return [
      {
        kind: 'closed',
        personId: week.personId,
        weekStart: week.weekStart,
        userId,
        ref: '',
        ...(version.status === 'sent_back' && version.approvalRequestId
          ? { withdraw: { requestId: version.approvalRequestId, weekId: week.id } }
          : {}),
      },
    ];
  });
}

/** One message in a transaction of its own. True when something new was said. */
async function perform(s: ScopedSession, task: Task): Promise<boolean> {
  if (task.withdraw) {
    await withdrawRequestAsSystem(s, task.withdraw.requestId, {
      comment: 'Attendance for this week is closed.',
      causedBy: { entityType: AUDIT.week, entityId: task.withdraw.weekId },
    });
  }
  return task.userId ? say(s, { ...task, userId: task.userId }) : false;
}

/** Sends the reminders due now, one organisation at a time. Reports counts and ids, never names. */
export async function runTimesheetReminders(
  db: Database,
  options: { now: Date },
): Promise<ReminderResult> {
  const result: ReminderResult = {
    orgs: 0,
    notSubmitted: 0,
    closed: 0,
    waiting: 0,
    errors: 0,
    failed: [],
  };
  const counter = { not_submitted: 'notSubmitted', closed: 'closed', waiting: 'waiting' } as const;
  for (const org of await db.select({ id: orgs.id }).from(orgs)) {
    result.orgs += 1;
    const actor = systemActor(org.id);
    for (const gather of [closeOut, missing, waiting]) {
      let failures = 0;
      try {
        const tasks = await withScope(db, actor, (s) => gather(s, options.now));
        for (const task of tasks) {
          try {
            if (await withScope(db, actor, (s) => perform(s, task)))
              result[counter[task.kind]] += 1;
          } catch {
            failures += 1;
            result.failed.push(`${task.kind}:${task.weekStart}:${task.personId}`);
          }
        }
        // When the sweep last read the closed weeks. Nothing depends on it: what is still to be
        // done is read from the weeks themselves.
        if (gather === closeOut) {
          await withScope(db, actor, (s) =>
            s.tx
              .update(timesheetSettings)
              .set({ closedSweptAt: options.now })
              .where(eq(timesheetSettings.orgId, org.id)),
          );
        }
      } catch {
        failures += 1;
      }
      result.errors += failures;
    }
  }
  return result;
}
