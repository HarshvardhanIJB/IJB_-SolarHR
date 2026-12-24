import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { employmentDetails, employments, exitCases, people } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  nextNumber,
  NotFoundError,
  sequenceKinds,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { PERSON_AUDIT, peoplePermissions as p } from './permissions';
import { personCondition, requireFullPerson, today } from './scope';
import { loadSummaries } from './summary';
import { employmentDetailsInput, parseInput } from './validation';

/*
 * Job facts of an employment (PPL-03): employee code, date of joining, employment type,
 * confirmation, contract end and exit dates. The code is issued once from the `employee_code` number sequence
 * of the person's legal entity: it is never reused and never renumbered, because a code that
 * exists is returned as it is. The exit date and reason of an employment with an approved exit case
 * belong to the case (WP-54): only offboarding writes them then.
 */

export type EmploymentDetailsRow = typeof employmentDetails.$inferSelect;

async function loadEmployment(s: ScopedSession, employmentId: string) {
  const [row] = await s.tx
    .select()
    .from(employments)
    .where(and(eq(employments.orgId, s.actor.orgId), eq(employments.id, employmentId)));
  if (!row) throw new NotFoundError();
  return row;
}

async function requireEmploymentManage(s: ScopedSession, employmentId: string) {
  const employment = await loadEmployment(s, employmentId);
  const { access } = await requireFullPerson(s, employment.personId);
  if (!access.manageEmployment) throw new AccessDeniedError();
  return employment;
}

/** The most recent employment of a person (the one the record shows), or null. */
export async function latestEmploymentId(
  s: ScopedSession,
  personId: string,
): Promise<string | null> {
  const [row] = await s.tx
    .select({ id: employments.id })
    .from(employments)
    .where(and(eq(employments.orgId, s.actor.orgId), eq(employments.personId, personId)))
    .orderBy(sql`${employments.startDate} desc`)
    .limit(1);
  return row?.id ?? null;
}

/**
 * The most recent employment of a person whose job facts the actor may change, or null when the
 * person has none. The right over the person is decided first, so somebody without it gets the same
 * answer whether or not the person has an employment.
 */
export async function manageableEmploymentId(
  s: ScopedSession,
  personId: string,
): Promise<string | null> {
  const { access } = await requireFullPerson(s, personId);
  if (!access.manageEmployment) throw new AccessDeniedError();
  return latestEmploymentId(s, personId);
}

/** Edits the job facts of an employment. Needs `people.employment.manage` in scope. */
export async function updateEmploymentDetails(
  s: ScopedSession,
  employmentId: string,
  input: unknown,
  /** Set only by offboarding, writing the exit of its own case. */
  options: { fromExitCase?: boolean } = {},
) {
  const employment = await requireEmploymentManage(s, employmentId);
  const data = parseInput(employmentDetailsInput, input);
  const [existing] = await s.tx
    .select()
    .from(employmentDetails)
    .where(
      and(
        eq(employmentDetails.orgId, s.actor.orgId),
        eq(employmentDetails.employmentId, employmentId),
      ),
    );
  const merged = {
    dateOfJoining:
      data.dateOfJoining !== undefined ? data.dateOfJoining : (existing?.dateOfJoining ?? null),
    confirmationDate:
      data.confirmationDate !== undefined
        ? data.confirmationDate
        : (existing?.confirmationDate ?? null),
    exitDate: data.exitDate !== undefined ? data.exitDate : (existing?.exitDate ?? null),
  };
  // Only a fixed-term contract has an end: another type given now takes the old one away.
  const type = data.employmentType ?? existing?.employmentType ?? 'permanent';
  if (type !== 'fixed_term') {
    if (data.contractEndDate) throw new ValidationError('errors.people.contractEndFixedTerm');
    if (existing?.contractEndDate) data.contractEndDate = null;
  }
  const contractEnd =
    data.contractEndDate !== undefined ? data.contractEndDate : (existing?.contractEndDate ?? null);
  if (contractEnd && merged.dateOfJoining && contractEnd < merged.dateOfJoining)
    throw new ValidationError('errors.people.badRange');
  if (
    merged.confirmationDate &&
    merged.dateOfJoining &&
    merged.confirmationDate < merged.dateOfJoining
  ) {
    throw new ValidationError('errors.people.badRange');
  }
  if (merged.exitDate && merged.dateOfJoining && merged.exitDate < merged.dateOfJoining) {
    throw new ValidationError('errors.people.badRange');
  }
  const exitChanges =
    (data.exitDate !== undefined && data.exitDate !== (existing?.exitDate ?? null)) ||
    (data.exitReason !== undefined && data.exitReason !== (existing?.exitReason ?? null));
  if (exitChanges && !options.fromExitCase) {
    const [owned] = await s.tx
      .select({ id: exitCases.id })
      .from(exitCases)
      .where(
        and(
          eq(exitCases.orgId, s.actor.orgId),
          eq(exitCases.employmentId, employmentId),
          inArray(exitCases.stage, ['approved', 'left']),
        ),
      );
    if (owned) throw new ConflictError('errors.people.exitFromCase');
  }
  const values = Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined),
  ) as Partial<typeof employmentDetails.$inferInsert>;
  if (existing) {
    await s.tx
      .update(employmentDetails)
      .set({ ...values, updatedBy: s.actor.userId })
      .where(eq(employmentDetails.id, existing.id));
  } else {
    await s.tx.insert(employmentDetails).values({
      ...values,
      orgId: s.actor.orgId,
      employmentId,
      dateOfJoining: values.dateOfJoining ?? employment.startDate,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    });
  }
  await s.audit({
    action: 'people.employment.update',
    entityType: PERSON_AUDIT,
    entityId: employment.personId,
    metadata: { employmentId, fields: Object.keys(values).sort() },
  });
}

export interface IssuedCode {
  employmentId: string;
  personId: string;
  employeeCode: string;
  /** False when the employment already had a code (nothing was issued). */
  issued: boolean;
}

/**
 * Issues the employee code of one employment from the entity's `employee_code` sequence. An
 * employment that already has a code gets the same code back: codes are never renumbered.
 */
export async function issueEmployeeCode(
  s: ScopedSession,
  employmentId: string,
): Promise<IssuedCode> {
  const employment = await requireEmploymentManage(s, employmentId);
  // Serialise issuing for this employment so a double click cannot take two numbers.
  await s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`employee-code:${employmentId}`}))`,
  );
  const [existing] = await s.tx
    .select()
    .from(employmentDetails)
    .where(
      and(
        eq(employmentDetails.orgId, s.actor.orgId),
        eq(employmentDetails.employmentId, employmentId),
      ),
    );
  if (existing?.employeeCode) {
    return {
      employmentId,
      personId: employment.personId,
      employeeCode: existing.employeeCode,
      issued: false,
    };
  }
  const [summary] = await loadSummaries(
    s,
    and(eq(people.orgId, s.actor.orgId), eq(people.id, employment.personId))!,
    { ids: [employment.personId] },
  );
  const entityId = summary?.legalEntityId ?? null;
  if (!entityId) throw new ValidationError('errors.people.noEntityForCode');
  const asOf = await today(s.tx, s.actor.orgId);
  const number = await nextNumber(s.tx, {
    orgId: s.actor.orgId,
    kind: sequenceKinds.employeeCode,
    legalEntityId: entityId,
    onDate: asOf,
  });
  try {
    if (existing) {
      await s.tx
        .update(employmentDetails)
        .set({ employeeCode: number.formatted, updatedBy: s.actor.userId })
        .where(eq(employmentDetails.id, existing.id));
    } else {
      await s.tx.insert(employmentDetails).values({
        orgId: s.actor.orgId,
        employmentId,
        employeeCode: number.formatted,
        dateOfJoining: employment.startDate,
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      });
    }
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause;
    if (cause?.code === '23505') throw new ConflictError('errors.people.codeTaken');
    throw error;
  }
  await s.audit({
    action: 'people.employee_code.issue',
    entityType: PERSON_AUDIT,
    entityId: employment.personId,
    metadata: { employmentId, employeeCode: number.formatted },
  });
  return {
    employmentId,
    personId: employment.personId,
    employeeCode: number.formatted,
    issued: true,
  };
}

export interface BulkIssueResult {
  issued: IssuedCode[];
  skipped: { employmentId: string; personId: string; reason: string }[];
}

/**
 * Issues codes for every employment in the actor's scope that lacks one and has not ended, oldest
 * joiners first so codes follow joining order. Employments that cannot be numbered (no legal
 * entity on the seat) are reported, not failed.
 */
export async function issueMissingEmployeeCodes(s: ScopedSession): Promise<BulkIssueResult> {
  const condition = await personCondition(s, p['people.employment.manage']);
  const asOf = await today(s.tx, s.actor.orgId);
  const result = await s.tx.execute<{ employment_id: string; person_id: string }>(sql`
    select e.id as employment_id, e.person_id
      from employments e
      join people on people.id = e.person_id
      left join employment_details ed on ed.employment_id = e.id
     where e.org_id = ${s.actor.orgId}::uuid
       and (ed.employee_code is null)
       and (e.end_date is null or e.end_date >= ${asOf}::date)
       and e.continued_by_employment_id is null
       and ${condition}
     order by coalesce(ed.date_of_joining, e.start_date), e.start_date, lower(people.full_name), e.id`);
  const out: BulkIssueResult = { issued: [], skipped: [] };
  for (const row of result.rows) {
    try {
      // A refusal (no legal entity on the seat) happens before any write, so the rest can go on.
      const issued = await issueEmployeeCode(s, row.employment_id);
      out.issued.push(issued);
    } catch (error) {
      if (error instanceof ValidationError) {
        out.skipped.push({
          employmentId: row.employment_id,
          personId: row.person_id,
          reason: error.code,
        });
      } else throw error;
    }
  }
  return out;
}

/**
 * Records the date of joining of an employment that has none yet, before something would otherwise
 * read the wrong day for it (a seat move changes the live row's start). Never changes a date that
 * is there.
 */
export async function ensureDateOfJoining(
  s: ScopedSession,
  employmentId: string,
  date: string,
): Promise<void> {
  const orgId = s.actor.orgId;
  const [row] = await s.tx
    .select({ personId: employments.personId, details: employmentDetails })
    .from(employments)
    .leftJoin(employmentDetails, eq(employmentDetails.employmentId, employments.id))
    .where(and(eq(employments.orgId, orgId), eq(employments.id, employmentId)));
  if (!row) throw new NotFoundError();
  if (row.details?.dateOfJoining) return;
  if (row.details) {
    await s.tx
      .update(employmentDetails)
      .set({ dateOfJoining: date, updatedBy: s.actor.userId })
      .where(eq(employmentDetails.id, row.details.id));
  } else {
    await s.tx.insert(employmentDetails).values({
      orgId,
      employmentId,
      dateOfJoining: date,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    });
  }
  await s.audit({
    action: 'people.employment.joining_date',
    entityType: PERSON_AUDIT,
    entityId: row.personId,
    after: { employmentId, dateOfJoining: date },
  });
}
