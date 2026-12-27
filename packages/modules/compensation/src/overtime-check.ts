import { and, desc, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import { employments, payAssignments, salaryStructureVersions } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { overtimeClassesOn } from '@solarhr/module-people';
import { RulesError, type RuleBook } from '@solarhr/rules';
import { annualPayOf } from './assignments';
import { employmentFactsList, orgToday, requirePermission } from './common';
import { compensationPermissions as p } from './permissions';
import { policyBook } from './policy';
import { computeSample } from './validate';

/*
 * HR's check list of overtime classes: people classed exempt whose wage is at or under the
 * supervisory wage of the law's definition of "worker" (the `worker_protection` pack). A supervisor
 * on such a wage is a worker, so their exemption can only rest on their work being mainly managerial
 * or administrative, which HR and legal must check. "Wage" is the Labour Codes' wage (the
 * `wages_definition` pack's `code_wages`), worked out from the person's own pay and structure; it is
 * narrower than the whole pay, so comparing the whole pay would list too few. Names only; no amount
 * leaves this function. For those who both read pay and propose classes.
 */

export interface ExemptionCheck {
  personId: string;
  name: string;
  title: string;
  gradeCode: string;
}

export interface ExemptionCheckList {
  asOf: string;
  /** False when the rules in force hold no supervisory wage, so nothing could be checked. */
  knownThreshold: boolean;
  /** Exempt, on a wage at or under the threshold. */
  people: ExemptionCheck[];
  /** Exempt, with no pay on record or no wage that could be worked out from it: not checked. */
  notChecked: (ExemptionCheck & { why: 'no_pay' | 'not_worked_out' })[];
  /** Exempt, and outside the pay this reader may see: not checked, and not named. */
  outsideScope: number;
}

/** A rule that is not there, as opposed to anything else going wrong while reading it. */
const MISSING_RULE = new Set(['NO_RULE', 'UNKNOWN_PACK', 'UNKNOWN_FIELD']);

async function thresholdOn(
  s: ScopedSession,
  date: string,
): Promise<{ book: RuleBook; threshold: bigint } | null> {
  try {
    const book = await policyBook(s);
    const threshold = book
      .resolve('worker_protection', { date, scope: { country: 'IN' } })
      .money('supervisory_wage_threshold');
    return { book, threshold };
  } catch (error) {
    if (error instanceof RulesError && MISSING_RULE.has(error.code)) return null;
    logFailure('supervisory wage not read', s.actor.orgId, error);
    throw error;
  }
}

/** A failure by the organisation and the error's code: never its message, which may hold figures. */
function logFailure(what: string, orgId: string, error: unknown): void {
  const kind =
    error instanceof RulesError ? error.code : error instanceof Error ? error.name : 'unknown';
  console.error(`[compensation] ${what} org=${orgId} error=${kind}`);
}

/** The Labour Codes' wage of one month, or null where it cannot be worked out from the structure. */
async function codeWageOf(
  s: ScopedSession,
  book: RuleBook,
  pay: { annualPayEnc: string; structureVersionId: string },
  person: { gradeCode: string; stateCode: string | null },
  date: string,
): Promise<bigint | null> {
  const [version] = await s.tx
    .select({ components: salaryStructureVersions.components })
    .from(salaryStructureVersions)
    .where(
      and(
        eq(salaryStructureVersions.orgId, s.actor.orgId),
        eq(salaryStructureVersions.id, pay.structureVersionId),
      ),
    );
  if (!version) return null;
  const annualPaise = await annualPayOf(s, pay);
  try {
    const result = computeSample({
      book,
      components: version.components,
      annualPaise,
      gradeCode: person.gradeCode,
      date,
      state: person.stateCode,
    });
    const wages = result.facts.wageBases?.['code_wages'];
    // A line that could not be worked out may leave the wage reading high, and the person off the
    // list: then they are named as not checked instead.
    if (result.issues.some((i) => i.severity === 'blocking')) return null;
    // No wage at all on a salary means the definition was not applied, not that they earn nothing.
    return wages !== undefined && wages > 0n ? wages : null;
  } catch (error) {
    logFailure('wage not worked out', s.actor.orgId, error);
    return null;
  }
}

/** Everyone employed on a date whose class is exempt. */
async function exemptOn(s: ScopedSession, date: string): Promise<Set<string>> {
  const orgId = s.actor.orgId;
  const employed = await s.tx
    .selectDistinct({ id: employments.personId })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, orgId),
        lte(employments.startDate, date),
        or(isNull(employments.endDate), gte(employments.endDate, date)),
      ),
    );
  const classes = await overtimeClassesOn(
    s.tx,
    orgId,
    employed.map((e) => e.id),
    date,
  );
  return new Set([...classes].filter(([, c]) => c.overtimeClass === 'exempt').map(([id]) => id));
}

export async function exemptionChecks(s: ScopedSession): Promise<ExemptionCheckList> {
  requirePermission(s, p['compensation.pay.read']);
  requirePermission(s, 'people.employment.manage');
  const orgId = s.actor.orgId;
  const today = await orgToday(s.tx, orgId);
  const rules = await thresholdOn(s, today);
  const nothing = { asOf: today, people: [], notChecked: [], outsideScope: 0 };
  if (!rules) return { ...nothing, knownThreshold: false };
  const exempt = await exemptOn(s, today);
  const inScope = (await employmentFactsList(s, today, p['compensation.pay.read'])).filter(
    (f) =>
      f.startDate <= today && (f.endDate === null || f.endDate >= today) && exempt.has(f.personId),
  );
  const people: ExemptionCheck[] = [];
  const notChecked: ExemptionCheckList['notChecked'] = [];
  for (const person of inScope) {
    const shown = {
      personId: person.personId,
      name: person.personName,
      title: person.title,
      gradeCode: person.gradeCode,
    };
    const [pay] = await s.tx
      .select({
        annualPayEnc: payAssignments.annualPayEnc,
        structureVersionId: payAssignments.structureVersionId,
      })
      .from(payAssignments)
      .where(
        and(
          eq(payAssignments.orgId, orgId),
          eq(payAssignments.employmentId, person.employmentId),
          inArray(payAssignments.status, ['active', 'superseded']),
          lte(payAssignments.effectiveFrom, today),
          or(isNull(payAssignments.effectiveTo), gte(payAssignments.effectiveTo, today)),
        ),
      )
      .orderBy(desc(payAssignments.effectiveFrom))
      .limit(1);
    if (!pay) {
      notChecked.push({ ...shown, why: 'no_pay' });
      continue;
    }
    const wages = await codeWageOf(s, rules.book, pay, person, today);
    if (wages === null) notChecked.push({ ...shown, why: 'not_worked_out' });
    else if (wages <= rules.threshold) people.push(shown);
  }
  const byName = (a: ExemptionCheck, b: ExemptionCheck) => a.name.localeCompare(b.name);
  people.sort(byName);
  notChecked.sort(byName);
  const outsideScope = exempt.size - new Set(inScope.map((f) => f.personId)).size;
  await s.audit({
    action: 'compensation.overtime_check.read',
    entityType: 'compensation.pay_assignment',
    entityId: orgId,
    after: {
      asOf: today,
      listed: people.length,
      notChecked: notChecked.length + outsideScope,
    },
  });
  return { asOf: today, knownThreshold: true, people, notChecked, outsideScope };
}
