import { and, asc, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import {
  departments,
  designations,
  employmentDetails,
  employments,
  exitCases,
  grades,
  positionVersions,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { maxDate, minDate, type PersonFacts, type SeatSegment } from './pure';

/*
 * Where each person sat, day by day, inside a cycle: the seats (department, grade, designation) of the
 * employments they held, from the position versions in force, and the day notice began. The
 * computation reads these as plain segments, so a joiner, a leaver and a seat move are all gaps or
 * changes in this list.
 */

export interface SeatFacts extends Pick<PersonFacts, 'segments' | 'noticeFrom' | 'team'> {
  employeeCode: string;
  /** The legal entity of the last seat held in the window, for the payroll run that pays it. */
  legalEntityId: string | null;
  /** The last day of the person's employment when it ended on or before `to`. */
  exitDate: string | null;
}

export async function seatFacts(
  s: ScopedSession,
  personIds: readonly string[],
  from: string,
  to: string,
): Promise<Map<string, SeatFacts>> {
  const out = new Map<string, SeatFacts>();
  if (personIds.length === 0) return out;
  const ids = [...new Set(personIds)];
  const jobs = await s.tx
    .select()
    .from(employments)
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        inArray(employments.personId, ids),
        lte(employments.startDate, to),
        or(isNull(employments.endDate), gte(employments.endDate, from)),
      ),
    )
    .orderBy(asc(employments.startDate));
  const codes = jobs.length
    ? await s.tx
        .select({
          employmentId: employmentDetails.employmentId,
          code: employmentDetails.employeeCode,
        })
        .from(employmentDetails)
        .where(
          and(
            eq(employmentDetails.orgId, s.actor.orgId),
            inArray(
              employmentDetails.employmentId,
              jobs.map((j) => j.id),
            ),
          ),
        )
    : [];
  const codeOf = new Map(codes.filter((c) => c.code).map((c) => [c.employmentId, c.code!]));
  const versions = jobs.length
    ? await s.tx
        .select({
          positionId: positionVersions.positionId,
          from: positionVersions.effectiveFrom,
          to: positionVersions.effectiveTo,
          department: departments.code,
          grade: grades.code,
          designation: designations.code,
          legalEntityId: positionVersions.legalEntityId,
        })
        .from(positionVersions)
        .innerJoin(departments, eq(departments.id, positionVersions.departmentId))
        .innerJoin(grades, eq(grades.id, positionVersions.gradeId))
        .leftJoin(designations, eq(designations.id, positionVersions.designationId))
        .where(
          and(
            eq(positionVersions.orgId, s.actor.orgId),
            inArray(positionVersions.positionId, [...new Set(jobs.map((j) => j.positionId))]),
            lte(positionVersions.effectiveFrom, to),
            or(isNull(positionVersions.effectiveTo), gte(positionVersions.effectiveTo, from)),
          ),
        )
    : [];
  const notices = await s.tx
    .select({ personId: exitCases.personId, noticeStart: exitCases.noticeStart })
    .from(exitCases)
    .where(
      and(
        eq(exitCases.orgId, s.actor.orgId),
        inArray(exitCases.personId, ids),
        inArray(exitCases.stage, ['approved', 'left']),
        isNull(exitCases.setAsideByCaseId),
      ),
    );
  const noticeOf = new Map<string, string>();
  for (const n of notices) {
    const had = noticeOf.get(n.personId);
    if (!had || n.noticeStart < had) noticeOf.set(n.personId, n.noticeStart);
  }
  for (const personId of ids) {
    const mine = jobs.filter((j) => j.personId === personId);
    const segments: SeatSegment[] = [];
    let legalEntityId: string | null = null;
    let exitDate: string | null = null;
    let code = '';
    for (const job of mine) {
      code = codeOf.get(job.id) ?? code;
      for (const v of versions.filter((x) => x.positionId === job.positionId)) {
        const start = maxDate(maxDate(job.startDate, v.from), from);
        const end = minDate(minDate(job.endDate ?? to, v.to ?? to), to);
        if (start > end) continue;
        segments.push({
          from: start,
          to: end,
          department: v.department,
          grade: v.grade,
          designation: v.designation ?? '',
        });
        legalEntityId = v.legalEntityId ?? legalEntityId;
      }
      if (job.endDate !== null && job.endDate <= to && !job.continuedByEmploymentId)
        exitDate = job.endDate;
    }
    segments.sort((a, b) => (a.from < b.from ? -1 : 1));
    const last = segments[segments.length - 1];
    out.set(personId, {
      employeeCode: code,
      segments,
      noticeFrom: noticeOf.get(personId) ?? null,
      team: last?.department ?? '',
      legalEntityId,
      exitDate,
    });
  }
  return out;
}
