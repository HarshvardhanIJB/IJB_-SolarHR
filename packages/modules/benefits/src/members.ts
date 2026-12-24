import { and, asc, eq, inArray, isNull, ne } from '@solarhr/db/orm';
import {
  benefitCards,
  benefitEnrolments,
  benefitMembers,
  benefitPolicies,
  benefitPolicyVersions,
} from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { AUDIT, type ExitCoverRule, type MemberClass } from './constants';
import {
  employmentChains,
  orgToday,
  personNames,
  requirePermission,
  visiblePeople,
} from './context';
import { benefitPermissions as p } from './permissions';
import { earlier, exitCoverEnd, sortByClass } from './pure';

/* Who a policy covers, and from when to when: the insurer's picture of it. */

export interface MemberView {
  id: string;
  policyId: string;
  policyName: string;
  personId: string;
  personName: string;
  employeeCode: string | null;
  memberClass: MemberClass;
  memberNumber: string;
  fullName: string;
  dateOfBirth: string | null;
  sumInsuredPaise: bigint;
  coverFrom: string;
  /** The last day of cover once an exit or a change has set one (never past the policy period). */
  coverTo: string | null;
  /** The last day of cover as things stand: `coverTo`, else the day the policy period ends. */
  lastDay: string;
  /** covered | ending | ended | never */
  state: 'covered' | 'ending' | 'ended' | 'never';
  cardId: string | null;
}

/**
 * Members with their cover as it stands: the stored end, the end an exit gives under the policy's
 * rule, or the end of the policy period, whichever is earliest. The caller has already decided who
 * may see them.
 */
export async function membersAsOf(
  s: ScopedSession,
  where: { policyId?: string; personId?: string },
  today: string,
): Promise<MemberView[]> {
  const rows = await s.tx
    .select({
      m: benefitMembers,
      policyName: benefitPolicies.name,
      periodTo: benefitPolicies.periodTo,
      exitCover: benefitPolicyVersions.exitCover,
      employmentId: benefitEnrolments.employmentId,
    })
    .from(benefitMembers)
    .innerJoin(benefitPolicies, eq(benefitPolicies.id, benefitMembers.policyId))
    .innerJoin(benefitEnrolments, eq(benefitEnrolments.id, benefitMembers.addedByEnrolmentId))
    .innerJoin(benefitPolicyVersions, eq(benefitPolicyVersions.id, benefitEnrolments.versionId))
    .where(
      and(
        eq(benefitMembers.orgId, s.actor.orgId),
        where.policyId ? eq(benefitMembers.policyId, where.policyId) : undefined,
        where.personId ? eq(benefitMembers.personId, where.personId) : undefined,
      ),
    )
    .orderBy(asc(benefitMembers.coverFrom), asc(benefitMembers.createdAt));
  const ids = rows.map((r) => r.m.personId);
  const names = await personNames(s, ids);
  const chains = await employmentChains(s, ids);
  const cards = rows.length
    ? await s.tx
        .select({ id: benefitCards.id, memberId: benefitCards.memberId })
        .from(benefitCards)
        .where(
          inArray(
            benefitCards.memberId,
            rows.map((r) => r.m.id),
          ),
        )
        .orderBy(asc(benefitCards.createdAt))
    : [];
  const card = new Map(cards.map((c) => [c.memberId, c.id]));
  return rows.map(({ m, policyName, periodTo, exitCover, employmentId }) => {
    let coverTo = m.coverTo === null ? null : earlier(m.coverTo, periodTo);
    const left = chains.get(employmentId)?.endsOn ?? null;
    if (left) {
      const end = exitCoverEnd(left, exitCover as ExitCoverRule);
      if (end <= periodTo) coverTo = coverTo === null ? end : earlier(coverTo, end);
    }
    const lastDay = coverTo ?? periodTo;
    const state =
      lastDay < m.coverFrom
        ? ('never' as const)
        : lastDay < today
          ? ('ended' as const)
          : coverTo === null
            ? ('covered' as const)
            : ('ending' as const);
    return {
      id: m.id,
      policyId: m.policyId,
      policyName,
      personId: m.personId,
      personName: names.get(m.personId)?.fullName ?? '',
      employeeCode: names.get(m.personId)?.employeeCode ?? null,
      memberClass: m.memberClass,
      memberNumber: m.memberNumber,
      fullName: m.fullName,
      dateOfBirth: m.dateOfBirth,
      sumInsuredPaise: m.sumInsuredPaise,
      coverFrom: m.coverFrom,
      coverTo,
      lastDay,
      state,
      cardId: card.get(m.id) ?? null,
    };
  });
}

export async function listMembers(
  s: ScopedSession,
  filter: { policyId?: string } = {},
): Promise<MemberView[]> {
  requirePermission(s, p['benefits.enrolment.read']);
  const today = await orgToday(s.tx, s.actor.orgId);
  const rows = (await membersAsOf(s, filter, today)).filter((m) => m.state !== 'never');
  const visible = await visiblePeople(
    s,
    rows.map((r) => r.personId),
    p['benefits.enrolment.read'],
  );
  return sortByClass(rows.filter((r) => visible.has(r.personId))).sort((a, b) =>
    a.personName.localeCompare(b.personName),
  );
}

/** The insurer's number for a member, in place of the one made here. */
export async function setMemberNumber(
  s: ScopedSession,
  memberId: string,
  memberNumber: string,
): Promise<void> {
  requirePermission(s, p['benefits.enrolment.manage']);
  const number = memberNumber.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9/_-]{1,39}$/.test(number))
    throw new ValidationError('errors.benefits.badMemberNumber');
  const [member] = await s.tx
    .select()
    .from(benefitMembers)
    .where(and(eq(benefitMembers.orgId, s.actor.orgId), eq(benefitMembers.id, memberId)))
    .for('update');
  if (!member) throw new NotFoundError();
  if (!(await visiblePeople(s, [member.personId], p['benefits.enrolment.manage'])).size)
    throw new NotFoundError();
  const [taken] = await s.tx
    .select({ id: benefitMembers.id })
    .from(benefitMembers)
    .where(
      and(
        eq(benefitMembers.orgId, s.actor.orgId),
        eq(benefitMembers.policyId, member.policyId),
        eq(benefitMembers.memberNumber, number),
        isNull(benefitMembers.coverTo),
        ne(benefitMembers.id, member.id),
      ),
    )
    .limit(1);
  if (taken) throw new ConflictError('errors.benefits.memberNumberTaken');
  await s.tx
    .update(benefitMembers)
    .set({ memberNumber: number, updatedBy: s.actor.userId })
    .where(eq(benefitMembers.id, memberId));
  await s.audit({
    action: 'benefits.member.number',
    entityType: AUDIT.member,
    entityId: memberId,
    before: { memberNumber: member.memberNumber },
    after: { memberNumber: number },
  });
}
