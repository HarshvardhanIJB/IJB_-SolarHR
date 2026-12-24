import { and, asc, eq, gte, inArray, isNotNull, isNull, sql } from '@solarhr/db/orm';
import { benefitDeductions, benefitEsiCover, benefitPolicies } from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  ScopedSession,
  getFieldCipher,
  systemActor,
  withScope,
} from '@solarhr/core';
import { payGroupsOfPeople, policyBook, previewPersonPay } from '@solarhr/module-payroll-run';
import { computeEmployee, salaryTaxCalculator } from '@solarhr/payroll';
import { AUDIT, PAYROLL_SOURCE_KEY, type EsiAnswer, type EsiCheck } from './constants';
import {
  orgToday,
  personFacts,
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
 * (no pay, no settings, no pay group) the answer is "not known", and nothing is assumed. Where asking
 * itself fails (a database error, anything unexpected), that is not an answer at all: `failed`.
 */

/** Thrown to undo the savepoint once the answer is in hand. */
class Discard extends Error {}

/** Payroll saying it has nothing to work from is "not known"; anything else is a failed check. */
export const checkOutcome = (error: unknown): EsiCheck =>
  error instanceof ConflictError && error.code === 'errors.payrollRun.noSettings'
    ? 'unknown'
    : 'failed';

export async function determineEsi(
  s: ScopedSession,
  facts: PersonFacts,
  today: string,
  asker: ScopedSession = s,
): Promise<EsiCheck> {
  const { legalEntityId, personId } = facts;
  if (!legalEntityId) return 'unknown';
  const month = monthStart(later(today, facts.joinedOn));
  let answer: EsiCheck = 'unknown';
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
  } catch (error) {
    if (!(error instanceof Discard)) answer = checkOutcome(error);
  }
  // The rollback took the preview's own entries with it, so this one says the check was run: who
  // asked, about whom, and nothing of what was seen. It is written in a transaction of its own, as
  // a refused approval is, so an action that is then refused cannot take it back.
  const entry = (on: ScopedSession) =>
    on.audit({
      action: 'benefits.esi.check',
      entityType: AUDIT.member,
      entityId: personId,
      metadata: { why: 'pay previewed to learn ESI status' },
    });
  if (asker.db) await withScope(asker.db, asker.actor, entry);
  else await entry(asker);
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

export interface RecordedEsi {
  answer: EsiAnswer;
  /** The date the answer on record is as of; null when there is none. */
  checkedOn: string | null;
}

/** The answer on record, without working anything out. */
export async function recordedEsi(s: ScopedSession, personId: string): Promise<RecordedEsi> {
  const [row] = await s.tx
    .select({ covered: benefitEsiCover.covered, asOf: benefitEsiCover.asOf })
    .from(benefitEsiCover)
    .where(and(eq(benefitEsiCover.orgId, s.actor.orgId), eq(benefitEsiCover.personId, personId)));
  if (!row) return { answer: 'unknown', checkedOn: null };
  return { answer: row.covered ? 'covered' : 'not_covered', checkedOn: row.asOf };
}

/** The policies not offered to staff under ESI: only while there are any is the answer kept. */
export async function policiesAsking(s: ScopedSession): Promise<string[]> {
  const rows = await s.tx
    .select({ id: benefitPolicies.id })
    .from(benefitPolicies)
    .where(and(eq(benefitPolicies.orgId, s.actor.orgId), eq(benefitPolicies.excludesEsi, true)));
  return rows.map((r) => r.id);
}

/**
 * Keeps an answer with its date. Whoever writes it (a locked run, or a decision), a member of a
 * policy in `asking` whose answer is no longer what it was is put to HR; cover is never ended here.
 * The write is the module's own, so the database lets this one person's row through for it.
 */
export async function noteEsi(
  s: ScopedSession,
  note: { personId: string; covered: boolean; asOf: string; asking: readonly string[] },
): Promise<void> {
  const { personId, covered, asOf, asking } = note;
  const held = await s.tx.execute<{ value: string | null }>(
    sql`select current_setting('solarhr.benefits_apply', true) as value`,
  );
  await s.tx.execute(sql`select set_config('solarhr.benefits_apply', ${personId}, true)`);
  const known = await recordedEsi(s, personId);
  // Membership is read from the deduction rows: payroll may not read the members.
  const [member] = asking.length
    ? await s.tx
        .select({ id: benefitDeductions.id })
        .from(benefitDeductions)
        .where(
          and(
            eq(benefitDeductions.orgId, s.actor.orgId),
            eq(benefitDeductions.personId, personId),
            isNull(benefitDeductions.toDate),
            inArray(benefitDeductions.policyId, [...asking]),
          ),
        )
        .limit(1)
    : [];
  const was = known.answer === 'unknown' ? false : known.answer === 'covered';
  const changed = member !== undefined && was !== covered;
  const set = {
    covered,
    asOf,
    updatedAt: new Date(),
    ...(changed ? { changedOn: asOf, decidedBy: null, decidedAt: null } : {}),
  };
  await s.tx
    .insert(benefitEsiCover)
    .values({ orgId: s.actor.orgId, personId, ...set })
    .onConflictDoUpdate({ target: benefitEsiCover.personId, set });
  await s.tx.execute(
    sql`select set_config('solarhr.benefits_apply', ${held.rows[0]?.value ?? ''}, true)`,
  );
}

/**
 * The answer where a decision is being made (enrolment preview and submission, approval, HR's
 * decision on a change): asked of payroll and kept with its date. A preview reuses an answer already
 * worked out today, so trying different family members does not build a pay preview each time.
 */
export async function checkEsi(
  s: ScopedSession,
  facts: PersonFacts,
  today: string,
  options: { reuseToday?: boolean; asker?: ScopedSession } = {},
): Promise<EsiCheck> {
  if (options.reuseToday) {
    const known = await recordedEsi(s, facts.personId);
    if (known.checkedOn === today) return known.answer;
  }
  const answer = await determineEsi(s, facts, today, options.asker);
  if (answer === 'covered' || answer === 'not_covered')
    await noteEsi(s, {
      personId: facts.personId,
      covered: answer === 'covered',
      asOf: today,
      asking: await policiesAsking(s),
    });
  return answer;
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
  const today = await orgToday(s.tx, s.actor.orgId);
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
        gte(benefitPolicies.periodTo, today),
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
  // HR decides on what payroll says now.
  const facts = await personFacts(s, personId, today);
  if (facts && (await checkEsi(s, facts, today)) === 'failed')
    throw new ConflictError('errors.benefits.esiCheckFailed');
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
