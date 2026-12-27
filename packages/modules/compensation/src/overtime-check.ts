import { and, desc, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import { payAssignments } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { overtimeClassesOn } from '@solarhr/module-people';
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

export async function exemptionChecks(
  s: ScopedSession,
): Promise<{ asOf: string; knownThreshold: boolean; people: ExemptionCheck[] }> {
  requirePermission(s, p['compensation.pay.read']);
  const orgId = s.actor.orgId;
  const today = await orgToday(s.tx, orgId);
  let threshold: bigint;
  try {
    const book = await policyBook(s);
    threshold = book
      .resolve('worker_protection', { date: today, scope: { country: 'IN' } })
      .money('supervisory_wage_threshold');
  } catch {
    return { asOf: today, knownThreshold: false, people: [] };
  }
  const facts = (await employmentFactsList(s, today, p['compensation.pay.read'])).filter(
    (f) => f.startDate <= today && (f.endDate === null || f.endDate >= today),
  );
  const classes = await overtimeClassesOn(
    s.tx,
    orgId,
    facts.map((f) => f.personId),
    today,
  );
  const exempt = facts.filter((f) => classes.get(f.personId)?.overtimeClass === 'exempt');
  const people: ExemptionCheck[] = [];
  for (const person of exempt) {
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
    if (!pay) continue;
    // A monthly wage of a twelfth of the annual pay: the whole pay, so never understated.
    if ((await annualPayOf(s, pay)) / 12n <= threshold)
      people.push({
        personId: person.personId,
        name: person.personName,
        title: person.title,
        gradeCode: person.gradeCode,
      });
  }
  people.sort((a, b) => a.name.localeCompare(b.name));
  await s.audit({
    action: 'compensation.overtime_check.read',
    entityType: 'compensation.pay_assignment',
    entityId: orgId,
    after: { asOf: today, listed: people.length },
  });
  return { asOf: today, knownThreshold: true, people };
}
