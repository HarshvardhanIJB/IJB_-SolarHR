import { and, eq, gte, inArray, lte, sql } from '@solarhr/db/orm';
import {
  attendanceDayMarkers,
  attendanceDeviceLines,
  attendanceDevices,
  attendanceDeviceUsers,
  attendanceLateDecisions,
  attendanceRegularisations,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { dayKey } from './device-seams';
import { leaveFor } from './seams';

/*
 * The days a person has already decided something about: a correction asked for or given, a day
 * marked on duty or from home, approved leave, a confirmed deduction for arriving late, or device
 * reads of the day still waiting that were the sender's own or that a second person rejected. A device read added to such a day is not an
 * ordinary import (WP-63a), so sending the same day again a minute off does not get round a no.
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
  // Held on a second person's account. Whose id it was is read on the date the device's clock
  // showed, as when it was matched: a night shift's small hours count for the day before.
  const onDevice = sql`(${attendanceDeviceLines.occurredAt} at time zone ${attendanceDevices.timeZone})::date`;
  const refused = await s.tx
    .select({
      personId: attendanceDeviceUsers.personId,
      date: attendanceDeviceLines.workDate,
    })
    .from(attendanceDeviceLines)
    .innerJoin(attendanceDevices, eq(attendanceDevices.id, attendanceDeviceLines.deviceId))
    .innerJoin(
      attendanceDeviceUsers,
      and(
        eq(attendanceDeviceUsers.orgId, attendanceDeviceLines.orgId),
        eq(attendanceDeviceUsers.deviceId, attendanceDeviceLines.deviceId),
        eq(attendanceDeviceUsers.deviceUserId, attendanceDeviceLines.deviceUserId),
        sql`${onDevice} between ${attendanceDeviceUsers.effectiveFrom}
            and coalesce(${attendanceDeviceUsers.effectiveTo}, 'infinity'::date)`,
      ),
    )
    .where(
      and(
        eq(attendanceDeviceLines.orgId, s.actor.orgId),
        eq(attendanceDeviceLines.status, 'waiting'),
        inArray(attendanceDeviceLines.waitingReason, ['own', 'rejected']),
        inArray(attendanceDeviceUsers.personId, people),
        gte(attendanceDeviceLines.workDate, from),
        lte(attendanceDeviceLines.workDate, to),
      ),
    );
  const leave = await leaveFor(s, { personIds: people, from, to });
  for (const row of [...corrections, ...markers, ...leave]) out.add(dayKey(row.personId, row.date));
  for (const row of refused) out.add(dayKey(row.personId, row.date!));
  for (const row of late)
    for (const date of [row.date, ...row.arrivals]) out.add(dayKey(row.personId, date));
  return out;
}
