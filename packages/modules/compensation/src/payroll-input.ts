import { and, asc, eq, inArray } from '@solarhr/db/orm';
import { contributionSettings, payAssignments, salaryStructureVersions } from '@solarhr/db';
import { type ScopedSession } from '@solarhr/core';
import type { EmployeeInput, SalaryVersion, StatutorySettings } from '@solarhr/payroll';
import type { Scope } from '@solarhr/rules';
import { annualPayOf } from './assignments';
import { ageOn, toStatutory } from './contributions';
import { employmentFacts, requireDate, requirePermission } from './common';
import { COUNTRY } from './packs';
import { compensationPermissions as p } from './permissions';
import { toSalaryVersion } from './structure-model';

/*
 * Ready-made payroll input (for the payroll run package). The three parts of the engine's
 * `EmployeeInput` that compensation owns: the rule scope, the effective-dated salary versions and
 * the statutory settings. Everything else (time, one-offs, tax, year to date, policy) is the run's.
 *
 * It decrypts the annual pay, so it needs `compensation.payroll_input.read`; the amounts go into
 * the engine's input and nowhere else (no log, audit or notification carries them).
 */

export interface PayrollInputParts {
  scope: Scope;
  salary: SalaryVersion[];
  /** Null when no contribution settings are in force: payroll must treat that as blocking. */
  statutory: StatutorySettings | null;
  /** Reasons the input is incomplete (translation-free stable codes). */
  problems: ('NO_PAY_ASSIGNMENT' | 'NO_CONTRIBUTION_SETTINGS' | 'MISSING_BIRTH_DATE')[];
}

export type PayrollPeriod = EmployeeInput['period'];

/**
 * `salary` holds the assignment in force at the start of the period and every later one that
 * starts inside it; each is the stored structure with the assigned annual pay as its variable, so
 * a mid-period revision is split by the engine. Statutory settings are those in force on the last
 * day of the period.
 */
export async function payrollInputFor(
  s: ScopedSession,
  employmentId: string,
  period: PayrollPeriod,
  /**
   * WP-39 (additive): `salary: false` reads scope and contribution settings only; no pay assignment
   * is read or decrypted, `salary` is empty and NO_PAY_ASSIGNMENT is never reported (a payment
   * after exit pays no salary).
   */
  options: { salary?: boolean } = {},
): Promise<PayrollInputParts> {
  requirePermission(s, p['compensation.payroll_input.read']);
  requireDate(period.from);
  requireDate(period.to);
  const facts = await employmentFacts(
    s,
    employmentId,
    period.to,
    p['compensation.payroll_input.read'],
  );
  const problems: PayrollInputParts['problems'] = [];

  const withSalary = options.salary !== false;
  const assignments = !withSalary
    ? []
    : await s.tx
        .select({ a: payAssignments, v: salaryStructureVersions })
        .from(payAssignments)
        .innerJoin(
          salaryStructureVersions,
          eq(salaryStructureVersions.id, payAssignments.structureVersionId),
        )
        .where(
          and(
            eq(payAssignments.orgId, s.actor.orgId),
            eq(payAssignments.employmentId, employmentId),
            inArray(payAssignments.status, ['active', 'superseded']),
          ),
        )
        .orderBy(asc(payAssignments.effectiveFrom));
  const relevant = assignments.filter(
    ({ a }) =>
      a.effectiveFrom <= period.to && (a.effectiveTo === null || a.effectiveTo >= period.from),
  );
  const salary: SalaryVersion[] = [];
  for (const { a, v } of relevant) {
    const atStart = await employmentFacts(
      s,
      employmentId,
      a.effectiveFrom < period.from ? period.from : a.effectiveFrom,
      p['compensation.payroll_input.read'],
    );
    salary.push(
      toSalaryVersion({
        effectiveFrom: a.effectiveFrom,
        components: v.components,
        annualPaise: await annualPayOf(s, a),
        gradeCode: atStart.gradeCode,
      }),
    );
  }
  if (withSalary && salary.length === 0) problems.push('NO_PAY_ASSIGNMENT');

  const settings = await s.tx
    .select()
    .from(contributionSettings)
    .where(
      and(
        eq(contributionSettings.orgId, s.actor.orgId),
        eq(contributionSettings.employmentId, employmentId),
        inArray(contributionSettings.status, ['active', 'superseded']),
      ),
    )
    .orderBy(asc(contributionSettings.effectiveFrom));
  const inForce = settings.filter(
    (r) => r.effectiveFrom <= period.to && (r.effectiveTo === null || r.effectiveTo >= period.to),
  )[0];
  let statutory: StatutorySettings | null = null;
  let state = facts.stateCode;
  if (!inForce) {
    problems.push('NO_CONTRIBUTION_SETTINGS');
  } else {
    if (inForce.pfMember && !facts.dateOfBirth) problems.push('MISSING_BIRTH_DATE');
    const mapped = toStatutory(
      inForce,
      facts.dateOfBirth ? ageOn(facts.dateOfBirth, period.to) : 0,
    );
    statutory = mapped.statutory;
    state = mapped.stateCode;
  }
  return {
    scope: {
      country: COUNTRY,
      ...(state ? { state } : {}),
      ...(facts.entityCode ? { entity: facts.entityCode } : {}),
      grade: facts.gradeCode,
    },
    salary,
    statutory,
    problems,
  };
}
