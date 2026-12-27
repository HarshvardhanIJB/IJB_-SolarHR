import { and, desc, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import { employments, payAssignments } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { overtimeClassesOn } from '@solarhr/module-people';
import { RulesError } from '@solarhr/rules';
import { annualPayOf } from './assignments';
import { employmentFactsList, orgToday, requirePermission } from './common';
import { compensationPermissions as p } from './permissions';
import { policyBook } from './policy';

/*
 * HR's check list of overtime classes: people classed exempt whose monthly wage is at or under the
 * supervisory wage of the law's definition of "worker" (the `worker_protection` pack). A supervisor
 * on such a wage is a worker, so their exemption can only rest on their work being mainly managerial
 * or administrative, which HR and legal must check. Names only; no amount leaves this function.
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
  /** Exempt, with no pay on record, so not checked. */
  noPay: ExemptionCheck[];
  /** Exempt, and outside the pay this reader may see: not checked, and not named. */
  outsideScope: number;
}

/** A rule that is not there, as opposed to anything else going wrong while reading it. */
const MISSING_RULE = new Set(['NO_RULE', 'UNKNOWN_PACK', 'UNKNOWN_FIELD']);

async function thresholdOn(s: ScopedSession, date: string): Promise<bigint | null> {
  try {
    const book = await policyBook(s);
    return book
      .resolve('worker_protection', { date, scope: { country: 'IN' } })
      .money('supervisory_wage_threshold');
  } catch (error) {
    if (error instanceof RulesError && MISSING_RULE.has(error.code)) return null;
    console.error(
      `[compensation] supervisory wage not read org=${s.actor.orgId} error=${
        error instanceof RulesError ? error.code : error instanceof Error ? error.name : 'unknown'
      }`,
    );
    throw error;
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
  const orgId = s.actor.orgId;
  const today = await orgToday(s.tx, orgId);
  const threshold = await thresholdOn(s, today);
  const nothing = { asOf: today, people: [], noPay: [], outsideScope: 0 };
  if (threshold === null) return { ...nothing, knownThreshold: false };
  const exempt = await exemptOn(s, today);
  const inScope = (await employmentFactsList(s, today, p['compensation.pay.read'])).filter(
    (f) =>
      f.startDate <= today && (f.endDate === null || f.endDate >= today) && exempt.has(f.personId),
  );
  const people: ExemptionCheck[] = [];
  const noPay: ExemptionCheck[] = [];
  for (const person of inScope) {
    const shown = {
      personId: person.personId,
      name: person.personName,
      title: person.title,
      gradeCode: person.gradeCode,
    };
    const [pay] = await s.tx
      .select({ annualPayEnc: payAssignments.annualPayEnc })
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
    // A monthly wage of a twelfth of the annual pay: the whole pay, so never understated.
    if (!pay) noPay.push(shown);
    else if ((await annualPayOf(s, pay)) / 12n <= threshold) people.push(shown);
  }
  const byName = (a: ExemptionCheck, b: ExemptionCheck) => a.name.localeCompare(b.name);
  people.sort(byName);
  noPay.sort(byName);
  const outsideScope = exempt.size - new Set(inScope.map((f) => f.personId)).size;
  await s.audit({
    action: 'compensation.overtime_check.read',
    entityType: 'compensation.pay_assignment',
    entityId: orgId,
    after: { asOf: today, listed: people.length, notChecked: noPay.length + outsideScope },
  });
  return { asOf: today, knownThreshold: true, people, noPay, outsideScope };
}
