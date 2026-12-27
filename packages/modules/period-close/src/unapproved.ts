import { and, eq, gt, gte, inArray, lte } from '@solarhr/db/orm';
import { attendanceDailyRecords, people } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import {
  countingDutyRequests,
  policyBook as attendanceBook,
  readGradePolicy,
  recordsResource,
} from '@solarhr/module-attendance';
import { overtimeClassesOn } from '@solarhr/module-people';
import { trustedSession } from './context';
import { policyBook, readOvertimePolicy } from './policy';

/*
 * Extra work nobody approved beforehand: recorded, shown, and earning nothing. Only for people with an
 * overtime class (the unclassed are treated as before): a weekly off or holiday worked, by anyone
 * classed, and for the eligible also a working day run over by the overtime policy's minimum. An
 * exempt person's longer working day earns nothing with or without approval, so it is not listed.
 */

export interface UnapprovedWork {
  personId: string;
  name: string;
  date: string;
  kind: 'overtime' | 'off_day';
  minutes: number;
}

/** In the reader's attendance scope, between two dates, newest first. */
export async function unapprovedWork(
  s: ScopedSession,
  input: { from: string; to: string },
): Promise<UnapprovedWork[]> {
  const records = await s.list(recordsResource, {
    where: and(
      gte(attendanceDailyRecords.workDate, input.from),
      lte(attendanceDailyRecords.workDate, input.to),
      gt(attendanceDailyRecords.workedMinutes, 0),
    ),
    limit: 5000,
  });
  if (records.length === 0) return [];
  const orgId = s.actor.orgId;
  const t = trustedSession(s);
  const ids = [...new Set(records.map((r) => r.personId))];
  const approvals = await countingDutyRequests(t.tx, orgId, ids, input.from, input.to);
  const classesOn = new Map<string, Awaited<ReturnType<typeof overtimeClassesOn>>>();
  const classOn = async (personId: string, date: string) => {
    let day = classesOn.get(date);
    if (!day) {
      day = await overtimeClassesOn(t.tx, orgId, ids, date);
      classesOn.set(date, day);
    }
    return day.get(personId)?.overtimeClass ?? null;
  };
  const overtime = await policyBook(s);
  const attendance = await attendanceBook(t);
  const found: Omit<UnapprovedWork, 'name'>[] = [];
  for (const r of records) {
    const classed = await classOn(r.personId, r.workDate);
    if (!classed) continue;
    const offDay = r.dayType !== 'working';
    if (!offDay && classed !== 'eligible') continue;
    const minutes = offDay ? r.workedMinutes : r.workedMinutes - r.expectedMinutes;
    const least = offDay
      ? (readGradePolicy(attendance, r.gradeCode, r.workDate)?.holidayWork.minMinutes ?? 1)
      : (readOvertimePolicy(overtime, r.gradeCode, r.workDate)?.minMinutes ?? 1);
    if (minutes < Math.max(1, least)) continue;
    const kind = offDay ? 'off_day' : 'overtime';
    if (approvals.has(`${r.personId}|${r.workDate}|${kind}`)) continue;
    found.push({ personId: r.personId, date: r.workDate, kind, minutes });
  }
  if (found.length === 0) return [];
  const names = new Map(
    (
      await t.tx
        .select({ id: people.id, name: people.fullName })
        .from(people)
        .where(
          and(
            eq(people.orgId, orgId),
            inArray(people.id, [...new Set(found.map((f) => f.personId))]),
          ),
        )
    ).map((p) => [p.id, p.name]),
  );
  return found
    .map((f) => ({ ...f, name: names.get(f.personId) ?? '' }))
    .sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
}
