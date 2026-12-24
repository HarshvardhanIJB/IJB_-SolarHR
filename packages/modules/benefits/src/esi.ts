import { and, asc, eq, isNotNull, isNull } from '@solarhr/db/orm';
import { benefitDeductions, benefitEsiCover, benefitPolicies } from '@solarhr/db';
import { NotFoundError, ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { payGroupsOfPeople, policyBook, previewPersonPay } from '@solarhr/module-payroll-run';
import { computeEmployee, salaryTaxCalculator } from '@solarhr/payroll';
import { AUDIT, PAYROLL_SOURCE_KEY, type EsiAnswer } from './constants';
import {
  orgToday,
  personNames,
  requirePermission,
  visiblePeople,
  type PersonFacts,
} from './context';
import { benefitPermissions as p } from './permissions';
import { later, monthEnd, monthStart } from './pure';

/*
 * Whether ESI covers a person is the payroll run's answer, never a rule of this module: the person's
 * pay is built as their next regular run would build it (pay set up, contribution settings, what
 * locked runs already did) and the engine's own coverage test is read. Where that cannot be done yet
 * (no pay, no settings, no pay group) the answer is "not known", and nothing is assumed.
 */

/** Thrown to undo the savepoint once the answer is in hand. */
class Discard extends Error {}

export async function determineEsi(
  s: ScopedSession,
  facts: PersonFacts,
  today: string,
): Promise<EsiAnswer> {
  const { legalEntityId, personId } = facts;
  if (!legalEntityId) return 'unknown';
  const month = monthStart(later(today, facts.joinedOn));
  let answer: EsiAnswer = 'unknown';
  try {
    // A savepoint that is always rolled back, because asking a question must leave nothing behind and a
    // pay preview writes as it goes: attendance periods not yet there (with their audit entries), and
    // the audit entry of reading a joining tax declaration. (Its own temporary run it undoes itself.)
    await s.tx.transaction(async (inner) => {
      // The system reads the pay; only the yes or no comes out.
      const system = new ScopedSession(inner, systemActor(s.actor.orgId), getFieldCipher());
      answer = await askPayroll(system, { legalEntityId, personId, month });
      throw new Discard();
    });
  } catch {
    // The discard, or pay that cannot be worked out yet: then the answer stays unknown.
  }
  return answer;
}

async function askPayroll(
  system: ScopedSession,
  input: { legalEntityId: string; personId: string; month: string },
): Promise<EsiAnswer> {
  const { legalEntityId, personId, month } = input;
  const groups = await payGroupsOfPeople(system, {
    legalEntityId,
    periodFrom: month,
    periodTo: monthEnd(month),
    personIds: [personId],
  });
  const payGroupId = groups.get(personId)?.[0];
  if (!payGroupId) return 'unknown';
  const preview = await previewPersonPay(system, {
    payGroupId,
    month: month.slice(0, 7),
    personId,
    skipSources: [PAYROLL_SOURCE_KEY],
  });
  if (!preview.input) return 'unknown';
  const result = computeEmployee(await policyBook(system), preview.input, {
    taxCalculator: salaryTaxCalculator,
  });
  const covered = result.facts.esi?.covered;
  if (covered === undefined) return 'unknown';
  return covered ? 'covered' : 'not_covered';
}

/** The answer on record, without working anything out. */
export async function recordedEsi(s: ScopedSession, personId: string): Promise<EsiAnswer> {
  const [row] = await s.tx
    .select({ covered: benefitEsiCover.covered })
    .from(benefitEsiCover)
    .where(and(eq(benefitEsiCover.orgId, s.actor.orgId), eq(benefitEsiCover.personId, personId)));
  if (!row) return 'unknown';
  return row.covered ? 'covered' : 'not_covered';
}

export interface EsiReview {
  personId: string;
  fullName: string;
  employeeCode: string | null;
  /** What payroll now says. */
  covered: boolean;
  changedOn: string;
  /** The cover held on policies not offered to staff under ESI. */
  policies: { policyId: string; name: string }[];
}

/** Members whose ESI answer changed and who wait for HR's decision. */
export async function listEsiReviews(s: ScopedSession): Promise<EsiReview[]> {
  requirePermission(s, p['benefits.enrolment.read']);
  const rows = await s.tx
    .select({
      personId: benefitEsiCover.personId,
      covered: benefitEsiCover.covered,
      changedOn: benefitEsiCover.changedOn,
      policyId: benefitPolicies.id,
      name: benefitPolicies.name,
    })
    .from(benefitEsiCover)
    .innerJoin(
      benefitDeductions,
      and(
        eq(benefitDeductions.personId, benefitEsiCover.personId),
        isNull(benefitDeductions.toDate),
      ),
    )
    .innerJoin(benefitPolicies, eq(benefitPolicies.id, benefitDeductions.policyId))
    .where(
      and(
        eq(benefitEsiCover.orgId, s.actor.orgId),
        isNotNull(benefitEsiCover.changedOn),
        eq(benefitPolicies.excludesEsi, true),
      ),
    )
    .orderBy(asc(benefitEsiCover.changedOn), asc(benefitPolicies.name));
  const ids = rows.map((r) => r.personId);
  const visible = await visiblePeople(s, ids, p['benefits.enrolment.read']);
  const names = await personNames(s, ids);
  const out = new Map<string, EsiReview>();
  for (const row of rows) {
    if (!visible.has(row.personId)) continue;
    const found = out.get(row.personId) ?? {
      personId: row.personId,
      fullName: names.get(row.personId)?.fullName ?? '',
      employeeCode: names.get(row.personId)?.employeeCode ?? null,
      covered: row.covered,
      changedOn: row.changedOn!,
      policies: [],
    };
    found.policies.push({ policyId: row.policyId, name: row.name });
    out.set(row.personId, found);
  }
  return [...out.values()];
}

/** HR's decision to leave the cover as it is. (Ending it is a change a second person approves.) */
export async function keepCover(s: ScopedSession, personId: string): Promise<void> {
  requirePermission(s, p['benefits.enrolment.manage']);
  if (!(await visiblePeople(s, [personId], p['benefits.enrolment.manage'])).has(personId))
    throw new NotFoundError();
  const today = await orgToday(s.tx, s.actor.orgId);
  const updated = await s.tx
    .update(benefitEsiCover)
    .set({ changedOn: null, decidedBy: s.actor.userId, decidedAt: new Date() })
    .where(
      and(
        eq(benefitEsiCover.orgId, s.actor.orgId),
        eq(benefitEsiCover.personId, personId),
        isNotNull(benefitEsiCover.changedOn),
      ),
    )
    .returning({ id: benefitEsiCover.id });
  if (updated.length === 0) throw new NotFoundError();
  await s.audit({
    action: 'benefits.esi.keep',
    entityType: AUDIT.member,
    entityId: personId,
    metadata: { decidedOn: today },
  });
}
