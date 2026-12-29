import { and, eq, gte, inArray, lte } from '@solarhr/db/orm';
import {
  attendanceDayMarkers,
  attendanceLateDecisions,
  attendanceRegularisations,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { dayKey } from './device-seams';
import { leaveFor } from './seams';

/*
 * The days a person has already decided something about: a correction asked for or given, a day
 * marked on duty or from home, approved leave, or a confirmed deduction for arriving late. A device
 * read that would change such a day is not an ordinary import (WP-63a).
 */

export async function decidedDays(
  s: ScopedSession,
  days: readonly { personId: string; date: string }[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (days.length === 0) return out;
  const people = [...new Set(days.map((d) => d.personId))];
  const dates = days.map((d) => d.date).sort();
  const [from, to] = [dates[0]!, dates.at(-1)!];
  const corrections = await s.tx
    .select({
      personId: attendanceRegularisations.personId,
      date: attendanceRegularisations.workDate,
    })
    .from(attendanceRegularisations)
    .where(
      and(
        eq(attendanceRegularisations.orgId, s.actor.orgId),
        inArray(attendanceRegularisations.personId, people),
        inArray(attendanceRegularisations.status, ['pending', 'approved', 'sent_back']),
        gte(attendanceRegularisations.workDate, from),
        lte(attendanceRegularisations.workDate, to),
      ),
    );
  const markers = await s.tx
    .select({ personId: attendanceDayMarkers.personId, date: attendanceDayMarkers.workDate })
    .from(attendanceDayMarkers)
    .where(
      and(
        eq(attendanceDayMarkers.orgId, s.actor.orgId),
        inArray(attendanceDayMarkers.personId, people),
        gte(attendanceDayMarkers.workDate, from),
        lte(attendanceDayMarkers.workDate, to),
      ),
    );
  // A deduction names the arrival that made it due and those counted with it.
  const late = await s.tx
    .select({
      personId: attendanceLateDecisions.personId,
      date: attendanceLateDecisions.workDate,
      arrivals: attendanceLateDecisions.arrivalDates,
    })
    .from(attendanceLateDecisions)
    .where(
      and(
        eq(attendanceLateDecisions.orgId, s.actor.orgId),
        inArray(attendanceLateDecisions.personId, people),
        eq(attendanceLateDecisions.decision, 'confirmed'),
      ),
    );
  const leave = await leaveFor(s, { personIds: people, from, to });
  for (const row of [...corrections, ...markers, ...leave]) out.add(dayKey(row.personId, row.date));
  for (const row of late)
    for (const date of [row.date, ...row.arrivals]) out.add(dayKey(row.personId, date));
  return out;
}
