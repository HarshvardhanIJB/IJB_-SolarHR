import { and, asc, eq, gte, isNull, or } from '@solarhr/db/orm';
import { employmentDetails, employments, people } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { personCondition } from '@solarhr/module-people';
import { orgToday, requirePermission } from './context';
import { benefitPermissions as p } from './permissions';

export interface BenefitStaff {
  personId: string;
  fullName: string;
  employeeCode: string | null;
}

/** The staff the caller may enrol or open a window for. */
export async function benefitStaff(s: ScopedSession): Promise<BenefitStaff[]> {
  requirePermission(s, p['benefits.enrolment.manage']);
  const today = await orgToday(s.tx, s.actor.orgId);
  const condition = await personCondition(s, p['benefits.enrolment.manage']);
  const rows = await s.tx
    .select({
      personId: people.id,
      fullName: people.fullName,
      code: employmentDetails.employeeCode,
    })
    .from(people)
    .innerJoin(employments, eq(employments.personId, people.id))
    .leftJoin(employmentDetails, eq(employmentDetails.employmentId, employments.id))
    .where(and(condition, or(isNull(employments.endDate), gte(employments.endDate, today))))
    .orderBy(asc(people.fullName));
  return [...new Map(rows.map((r) => [r.personId, r])).values()].map((r) => ({
    personId: r.personId,
    fullName: r.fullName,
    employeeCode: r.code,
  }));
}
