import { and, eq, gte, isNull, lte, or } from '@solarhr/db/orm';
import { employments, people, positionVersions, timesheetWeeks } from '@solarhr/db';
import { hasPermission, type ScopedSession } from '@solarhr/core';
import { now as clockNow } from './clock';
import { asksFor, fillerRules, loadDays, orgSettings, today as orgToday } from './context';
import { timesheetPermissions as p } from './permissions';
import { addDays, availableMinutes, datesIn, isClosedWeek, weekRange } from './pure';
import { lockedDates } from './weeks';

/*
 * What the home and the navigation need to know about the signed-in person's own timesheet, with as
 * few reads as will answer it: most people are asked nothing, and then nothing more is read.
 */

export interface OwnTimesheet {
  /** Show the entry: the setting asks this person, or they have recent weeks. */
  asked: boolean;
  /** The first day of a finished week still to be sent, or null. */
  dueWeek: string | null;
}

const NOTHING: OwnTimesheet = { asked: false, dueWeek: null };
/** A person the setting no longer asks still reaches their weeks of this many days back. */
const RECENT_DAYS = 62;

export async function ownTimesheet(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<OwnTimesheet> {
  if (!s.actor.userId || !hasPermission(s.actor, p['timesheets.week.submit'])) return NOTHING;
  const [person] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        eq(people.userId, s.actor.userId),
        eq(people.active, true),
      ),
    );
  if (!person) return NOTHING;
  const today = await orgToday(s, options.now ?? clockNow());
  const recent = await s.tx
    .select({
      from: timesheetWeeks.weekStart,
      status: timesheetWeeks.status,
      approvedVersion: timesheetWeeks.approvedVersion,
    })
    .from(timesheetWeeks)
    .where(
      and(
        eq(timesheetWeeks.orgId, s.actor.orgId),
        eq(timesheetWeeks.personId, person.id),
        gte(timesheetWeeks.weekStart, addDays(today, -RECENT_DAYS)),
      ),
    );
  const rules = await fillerRules(s);
  if (rules.length === 0) return { asked: recent.length > 0, dueWeek: null };
  const [seat] = await s.tx
    .select({
      positionId: positionVersions.positionId,
      departmentId: positionVersions.departmentId,
      gradeId: positionVersions.gradeId,
    })
    .from(employments)
    .innerJoin(
      positionVersions,
      and(
        eq(positionVersions.positionId, employments.positionId),
        lte(positionVersions.effectiveFrom, today),
        or(isNull(positionVersions.effectiveTo), gte(positionVersions.effectiveTo, today)),
      ),
    )
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        eq(employments.personId, person.id),
        lte(employments.startDate, today),
        or(isNull(employments.endDate), gte(employments.endDate, today)),
      ),
    );
  const askedNow = seat !== undefined && asksFor(seat, rules);
  if (!askedNow) return { asked: recent.length > 0, dueWeek: null };

  const settings = await orgSettings(s);
  const current = weekRange(today, settings.weekStartDay);
  const last = weekRange(addDays(current.from, -1), settings.weekStartDay);
  // An approved week has been sent, whatever a correction of it is doing.
  const sent = recent.some(
    (w) => w.from === last.from && (w.status === 'submitted' || w.approvedVersion !== null),
  );
  // A sent-back week is already a row of its own (the approval inbox's "sent back to you").
  const returned = recent.some((w) => w.from === last.from && w.status === 'sent_back');
  if (sent || returned || today <= addDays(last.to, settings.remindAfterDays)) {
    return { asked: true, dueWeek: null };
  }
  const days = (await loadDays(s, [person.id], last)).get(person.id) ?? [];
  const due = days.some((d) => d.asked && availableMinutes(d) > 0);
  const dates = datesIn(last);
  const closed = isClosedWeek(dates, await lockedDates(s, person.id, dates));
  return { asked: true, dueWeek: due && !closed ? last.from : null };
}
