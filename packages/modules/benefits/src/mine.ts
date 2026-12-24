import { and, desc, eq, gte, inArray, isNull, sql } from '@solarhr/db/orm';
import {
  benefitDeductions,
  benefitEnrolments,
  benefitPolicies,
  benefitPremiumRecoveries,
  nominees as personNominees,
} from '@solarhr/db';
import { hasPermission, type ScopedSession } from '@solarhr/core';
import type { BenefitKind, EnrolmentStatus, PartMonth } from './constants';
import { findOwnPerson, orgToday, personFacts, requirePermission } from './context';
import {
  eligibility,
  storedWindows,
  windowsFor,
  type EligibilityProblem,
  type OpenWindow,
} from './eligibility';
import { recordedEsi, type RecordedEsi } from './esi';
import { familySuggestions, listDependants, type DependantRow } from './enrolments';
import type { FamilySuggestion } from './enrolments';
import { membersAsOf, type MemberView } from './members';
import { periodOf, readWindowDays, termsForAll, type PolicyRow } from './policies';
import { benefitPermissions as p } from './permissions';
import { sortByClass, usualShare } from './pure';

/* The employee's own page: what they have, who is covered, what they pay, and what is open to them. */

export interface MyPolicy {
  id: string;
  kind: BenefitKind;
  name: string;
  insurer: string;
  policyNumber: string;
  periodFrom: string;
  periodTo: string;
  problem: EligibilityProblem | null;
  /** A waiting enrolment HR holds because ESI cover is not known. */
  held: boolean;
  /** Where the policy is not offered under ESI: the answer on record and its date. */
  esi: RecordedEsi | null;
  window: OpenWindow | null;
  covered: MemberView[];
  annualEmployeePaise: bigint | null;
  /** This month's share under the current enrolment. */
  monthlyEmployeePaise: bigint | null;
  deductedPaise: bigint;
  enrolment: { id: string; status: EnrolmentStatus } | null;
}

export interface MyBenefits {
  today: string;
  personId: string | null;
  policies: MyPolicy[];
  dependants: DependantRow[];
  suggestions: FamilySuggestion[];
  /** The insurance nominees on the person's own record, for a term policy. */
  nominees: { fullName: string; relation: string; shareBp: number }[];
}

export async function myBenefits(s: ScopedSession): Promise<MyBenefits> {
  requirePermission(s, p['benefits.self.manage']);
  const today = await orgToday(s.tx, s.actor.orgId);
  const personId = await findOwnPerson(s);
  const empty: MyBenefits = {
    today,
    personId,
    policies: [],
    dependants: [],
    suggestions: [],
    nominees: [],
  };
  if (!personId) return empty;
  const facts = await personFacts(s, personId, today);
  const members = sortByClass(await membersAsOf(s, { personId }, today));
  const days = await readWindowDays(s);
  const all = await s.tx
    .select()
    .from(benefitPolicies)
    .where(
      and(
        eq(benefitPolicies.orgId, s.actor.orgId),
        inArray(benefitPolicies.status, ['active', 'closed']),
      ),
    )
    .orderBy(benefitPolicies.kind, desc(benefitPolicies.periodFrom));

  const enrolments = await s.tx
    .select({
      id: benefitEnrolments.id,
      policyId: benefitEnrolments.policyId,
      status: benefitEnrolments.status,
      holdReason: benefitEnrolments.holdReason,
    })
    .from(benefitEnrolments)
    .where(
      and(
        eq(benefitEnrolments.orgId, s.actor.orgId),
        eq(benefitEnrolments.personId, personId),
        isNull(benefitEnrolments.writeOffPaise),
      ),
    )
    .orderBy(benefitEnrolments.createdAt);
  const deductions = await s.tx
    .select()
    .from(benefitDeductions)
    .where(
      and(
        eq(benefitDeductions.orgId, s.actor.orgId),
        eq(benefitDeductions.personId, personId),
        isNull(benefitDeductions.toDate),
      ),
    );
  const taken = await s.tx
    .select({
      policyId: benefitPremiumRecoveries.policyId,
      total: sql<string>`sum(${benefitPremiumRecoveries.amountPaise})`,
    })
    .from(benefitPremiumRecoveries)
    .where(
      and(
        eq(benefitPremiumRecoveries.orgId, s.actor.orgId),
        eq(benefitPremiumRecoveries.personId, personId),
      ),
    )
    .groupBy(benefitPremiumRecoveries.policyId);

  // Never worked out here: opening this page builds no pay preview.
  const esi = all.some((x) => x.excludesEsi)
    ? await recordedEsi(s, personId)
    : { answer: 'unknown' as const, checkedOn: null };
  const terms = await termsForAll(
    s,
    all.map((x) => x.id),
    today,
  );
  const stored = await storedWindows(s, personId, today);

  const policies: MyPolicy[] = [];
  for (const policy of all) {
    const covered = members.filter(
      (m) => m.policyId === policy.id && (m.state === 'covered' || m.state === 'ending'),
    );
    const enrolment = enrolments.filter((e) => e.policyId === policy.id).at(-1) ?? null;
    const problem = facts
      ? eligibility(policy, facts, terms.get(policy.id) ?? null, esi.answer, today)
      : 'entity';
    // A policy that has ended or closed is shown only while the person was covered by it.
    if ((policy.status === 'closed' || policy.periodTo < today) && covered.length === 0) continue;
    // Another company's policy is not this person's business at all.
    if (problem === 'entity' && covered.length === 0) continue;
    const window =
      facts && !problem ? (windowsFor(facts, policy, days, today, stored)[0] ?? null) : null;
    const deduction = deductions.find((d) => d.policyId === policy.id);
    policies.push({
      id: policy.id,
      kind: policy.kind,
      name: policy.name,
      insurer: policy.insurer,
      policyNumber: policy.policyNumber,
      periodFrom: policy.periodFrom,
      periodTo: policy.periodTo,
      problem: covered.length > 0 && problem === 'esi' ? null : problem,
      held: Boolean(enrolment?.holdReason) && enrolment?.status === 'pending',
      esi: policy.excludesEsi ? esi : null,
      window,
      covered,
      annualEmployeePaise: deduction?.annualEmployeePaise ?? null,
      monthlyEmployeePaise: deduction
        ? usualShare(
            deduction.annualEmployeePaise,
            periodOf(policy as PolicyRow),
            today,
            deduction.partMonth as PartMonth,
          )
        : null,
      deductedPaise: BigInt(taken.find((t) => t.policyId === policy.id)?.total ?? '0'),
      enrolment: enrolment ? { id: enrolment.id, status: enrolment.status } : null,
    });
  }
  const dependants = await listDependants(s, personId);
  const nominees = await s.tx
    .select({
      fullName: personNominees.fullName,
      relation: personNominees.relation,
      shareBp: personNominees.shareBp,
    })
    .from(personNominees)
    .where(
      and(
        eq(personNominees.orgId, s.actor.orgId),
        eq(personNominees.personId, personId),
        eq(personNominees.nominationType, 'insurance'),
        isNull(personNominees.effectiveTo),
      ),
    );
  return {
    ...empty,
    policies,
    dependants,
    suggestions: await familySuggestions(s, personId, dependants),
    nominees,
  };
}

/**
 * What Home shows the person: each enrolment window open to them that they have not used. Nothing for
 * someone without a person record or without `benefits.self.manage`. A request of its own (Home's
 * query budget is not ours to spend), with a fixed number of queries however many policies, windows or
 * members there are; ESI is read from the record only, never worked out here.
 */
export async function openEnrolmentWindows(
  s: ScopedSession,
): Promise<{ policyId: string; policyName: string; closesOn: string }[]> {
  if (!hasPermission(s.actor, p['benefits.self.manage'])) return [];
  const personId = await findOwnPerson(s);
  if (!personId) return [];
  const today = await orgToday(s.tx, s.actor.orgId);
  const policies = await s.tx
    .select()
    .from(benefitPolicies)
    .where(
      and(
        eq(benefitPolicies.orgId, s.actor.orgId),
        eq(benefitPolicies.status, 'active'),
        gte(benefitPolicies.periodTo, today),
      ),
    )
    .orderBy(benefitPolicies.kind, benefitPolicies.name);
  if (policies.length === 0) return [];
  const facts = await personFacts(s, personId, today);
  if (!facts) return [];
  const days = await readWindowDays(s);
  const terms = await termsForAll(
    s,
    policies.map((x) => x.id),
    today,
  );
  const esi = (await recordedEsi(s, personId)).answer;
  const stored = await storedWindows(s, personId, today);
  const members = await membersAsOf(s, { personId }, today);
  const waiting = await s.tx
    .select({ policyId: benefitEnrolments.policyId })
    .from(benefitEnrolments)
    .where(
      and(
        eq(benefitEnrolments.orgId, s.actor.orgId),
        eq(benefitEnrolments.personId, personId),
        eq(benefitEnrolments.status, 'pending'),
      ),
    );
  return policies.flatMap((policy) => {
    if (waiting.some((w) => w.policyId === policy.id)) return [];
    if (eligibility(policy, facts, terms.get(policy.id) ?? null, esi, today)) return [];
    const window = windowsFor(facts, policy, days, today, stored)[0];
    if (!window) return [];
    // Joining and renewal are not asked for again once enrolled; an event's window is its own.
    const enrolled = members.some(
      (m) => m.policyId === policy.id && (m.state === 'covered' || m.state === 'ending'),
    );
    if (enrolled && (window.reason === 'joining' || window.reason === 'renewal')) return [];
    return [{ policyId: policy.id, policyName: policy.name, closesOn: window.to }];
  });
}
