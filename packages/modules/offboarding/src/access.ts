import { and, eq, gte, inArray, isNull, lt, ne, or, sql } from '@solarhr/db/orm';
import {
  employments,
  exitCases,
  orgs,
  type Database,
  type ExitAccessProblem,
  type ExitCaseRow,
} from '@solarhr/db';
import {
  changeExitAccess,
  ConflictError,
  DomainError,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import { now as clockNow } from './clock';
import { AUDIT } from './constants';
import { orgToday } from './context';
import {
  caseRow,
  employmentRow,
  event,
  liveCaseOf,
  liveJob,
  personUser,
  updateCase,
} from './load';
import { markReinstated } from './reinstate';
import { employmentReopened } from './pure/stages';
import { FORMER_ROLE, FORMER_ROLE_SPEC } from './permissions';
import { policyOn } from './policy';
import { ACCESS_RETRY, mergeAccessRecord } from './pure/access';
import { addDays, birthdayAt, monthEnd } from './pure/dates';

/*
 * The daily offboarding work (worker `offboarding.daily`):
 *  - the day after the last working day (the organisation's date), the person's staff roles end,
 *    their sessions end and a `former_employee` role lets them read their own documents for the
 *    pack's number of days; the case is "left";
 *  - when that access runs out, the login is disabled;
 *  - contract ends and retirements within the pack's lead time are proposed to HR as cases, never
 *    approved by themselves.
 * Every account change goes through core's one audited function (`changeExitAccess`). What it could
 * not do is written on the case (`accessProblem`), shown there and raised as a need, and tried again.
 */

export interface DailyResult {
  left: number;
  reinstated: number;
  disabled: number;
  proposed: number;
  failed: number;
}

async function eachOrg(db: Database, work: (orgId: string) => Promise<void>, result: DailyResult) {
  const list = await db.select({ id: orgs.id }).from(orgs);
  for (const { id } of list) {
    try {
      await work(id);
    } catch (error) {
      result.failed += 1;
      console.warn(`[offboarding] daily work failed: ${(error as Error).name}`);
    }
  }
}

/** Another open job: the person was hired again (or holds a second one); their access is its. */
async function hasOtherJob(
  s: ScopedSession,
  row: Pick<ExitCaseRow, 'personId' | 'employmentId'>,
  today: string,
): Promise<boolean> {
  const [other] = await trustedSession(s)
    .tx.select({ id: employments.id })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        eq(employments.personId, row.personId),
        ne(employments.id, row.employmentId),
        isNull(employments.continuedByEmploymentId),
        or(isNull(employments.endDate), gte(employments.endDate, today)),
      ),
    )
    .limit(1);
  return Boolean(other);
}

async function noteAccessProblem(
  s: ScopedSession,
  row: ExitCaseRow,
  problem: ExitAccessProblem,
): Promise<void> {
  if (row.accessProblem === problem) return;
  await updateCase(s, row, { accessProblem: problem });
  await event(s, row, 'access_problem', { restricted: true });
  await s.audit({
    action: 'offboarding.exit.access_problem',
    entityType: AUDIT.case,
    entityId: row.id,
    before: { accessProblem: row.accessProblem },
    after: { accessProblem: problem },
  });
}

/** A failure that rolled everything back is still written on the case, in its own transaction. */
async function recordFailure(
  db: Database,
  orgId: string,
  caseId: string,
  problem: ExitAccessProblem,
): Promise<void> {
  try {
    await withScope(db, systemActor(orgId), async (s) => {
      const row = await caseRow(s, caseId, { lock: true });
      await noteAccessProblem(s, row, problem);
    });
  } catch (error) {
    console.warn(`[offboarding] could not note a failure: ${(error as Error).name}`);
  }
}

/**
 * Moves every approved exit whose last working day has passed to "left", one case at a time, and
 * tries again where the account change of an exit already "left" did not go through.
 */
async function leaveDue(db: Database, orgId: string, now: Date, result: DailyResult) {
  const due = await withScope(db, systemActor(orgId), async (s) => {
    const today = await orgToday(s.tx, orgId, now);
    return s.tx
      .select({ id: exitCases.id })
      .from(exitCases)
      .where(
        and(
          eq(exitCases.orgId, orgId),
          lt(exitCases.approvedLastDay, today),
          or(
            eq(exitCases.stage, 'approved'),
            and(eq(exitCases.stage, 'left'), inArray(exitCases.accessProblem, [...ACCESS_RETRY])),
          ),
        ),
      );
  });
  for (const { id } of due) {
    try {
      const done = await withScope(db, systemActor(orgId), (s) => leaveOne(s, id, now));
      if (done.left) result.left += 1;
      if (done.failed) result.failed += 1;
    } catch (error) {
      result.failed += 1;
      console.warn(`[offboarding] leave failed: ${(error as Error).name}`);
      await recordFailure(db, orgId, id, 'not_changed');
    }
  }
}

type AccessOutcome = Pick<
  typeof exitCases.$inferInsert,
  'accessState' | 'accessUntil' | 'accessRecord' | 'accessChangedAt'
> & { accessProblem: ExitAccessProblem | null; failed?: boolean };

/** The account change of a person who has left; what could not be done is said, not thrown. */
async function changeAccess(
  s: ScopedSession,
  row: ExitCaseRow,
  lastDay: string,
  today: string,
  now: Date,
): Promise<AccessOutcome> {
  const userId = await personUser(s, row.personId);
  if (!userId) return { accessState: 'staff', accessProblem: null };
  if (await hasOtherJob(s, row, today))
    return { accessState: 'staff', accessUntil: null, accessProblem: 'still_employed' };
  // The staff roles were ended before; only the former-employee access is still owed.
  const formerOnly = row.accessProblem === 'former_access';
  let accessUntil: string | null = null;
  try {
    const policy = await policyOn(s, lastDay);
    accessUntil = addDays(lastDay, Math.max(1, policy.formerAccessDays));
  } catch (error) {
    // Without the number of days nobody gets former access; the staff roles still end.
    if (!(error instanceof DomainError)) throw error;
  }
  await s.tx.execute(sql`savepoint offboarding_access`);
  try {
    const out = await changeExitAccess(s.tx, s.actor, {
      mode: 'leave',
      userId,
      lastWorkingDay: lastDay,
      formerRole: FORMER_ROLE_SPEC,
      accessUntil,
      formerOnly,
    });
    await s.tx.execute(sql`release savepoint offboarding_access`);
    return {
      accessState: 'former',
      accessUntil: out.formerGranted ? accessUntil : null,
      accessRecord: mergeAccessRecord(row.accessRecord, out.record),
      accessChangedAt: now,
      accessProblem: out.formerGranted ? null : 'former_access',
      failed: !out.formerGranted,
    };
  } catch (error) {
    await s.tx.execute(sql`rollback to savepoint offboarding_access`);
    if (formerOnly) return { accessProblem: 'former_access', failed: true };
    const onlyAdmin =
      error instanceof DomainError && error.code === 'errors.core.onlyAdministrator';
    return {
      accessState: 'staff',
      accessUntil: null,
      accessProblem: onlyAdmin ? 'only_administrator' : 'not_changed',
      failed: true,
    };
  }
}

export async function leaveOne(
  s: ScopedSession,
  caseId: string,
  now: Date,
): Promise<{ left: boolean; failed: boolean }> {
  const nothing = { left: false, failed: false };
  const [row] = await s.tx
    .select()
    .from(exitCases)
    .where(eq(exitCases.id, caseId))
    .for('update', { skipLocked: true });
  const retry = row?.stage === 'left' && ACCESS_RETRY.some((x) => x === row.accessProblem);
  if (!row?.approvedLastDay || (row.stage !== 'approved' && !retry)) return nothing;
  const today = await orgToday(s.tx, s.actor.orgId, now);
  if (row.approvedLastDay >= today) return nothing;
  const job = await employmentRow(s, row.employmentId);
  // A row closed by a seat move is history (WP-55): the job never acts on it.
  if (job.continuedByEmploymentId) throw new ConflictError('errors.offboarding.movedSeat');
  // The employment is open again (reinstated): nobody leaves, access stays as it is.
  if (
    employmentReopened({ stage: row.stage, lastDay: row.approvedLastDay, endDate: job.endDate })
  ) {
    await markReinstated(s, row);
    return nothing;
  }
  const { failed = false, ...access } = await changeAccess(
    s,
    row,
    row.approvedLastDay,
    today,
    now,
  );
  await updateCase(s, row, { ...access, stage: 'left' });
  const unchanged =
    access.accessProblem === 'not_changed' || access.accessProblem === 'only_administrator';
  if (row.stage === 'approved') {
    await event(s, row, unchanged ? 'left_unchanged' : 'left');
    await s.audit({
      action: 'offboarding.exit.left',
      entityType: AUDIT.case,
      entityId: row.id,
      before: { stage: 'approved' },
      after: {
        stage: 'left',
        accessUntil: access.accessUntil ?? null,
        accessProblem: access.accessProblem,
      },
    });
  } else if (access.accessProblem !== row.accessProblem) {
    await event(s, row, access.accessProblem ? 'access_problem' : 'access_changed', {
      restricted: true,
    });
    await s.audit({
      action: 'offboarding.exit.access_retried',
      entityType: AUDIT.case,
      entityId: row.id,
      before: { accessProblem: row.accessProblem },
      after: { accessProblem: access.accessProblem },
    });
  }
  return { left: row.stage === 'approved', failed };
}

/** Cases (approved or left) whose employment is open again become `reinstated`; access stays. */
async function reinstateDue(db: Database, orgId: string, result: DailyResult) {
  await withScope(db, systemActor(orgId), async (s) => {
    const open = await s.tx
      .select({
        row: exitCases,
        endDate: employments.endDate,
        movedTo: employments.continuedByEmploymentId,
      })
      .from(exitCases)
      .innerJoin(employments, eq(employments.id, exitCases.employmentId))
      .where(and(eq(exitCases.orgId, orgId), inArray(exitCases.stage, ['approved', 'left'])))
      .for('update', { of: exitCases, skipLocked: true });
    for (const { row, endDate, movedTo } of open) {
      if (movedTo) continue;
      if (!employmentReopened({ stage: row.stage, lastDay: row.approvedLastDay, endDate }))
        continue;
      await markReinstated(s, row);
      result.reinstated += 1;
    }
  });
}

/** Disables the login of one former employee, unless they are working here again. */
async function disableOne(
  s: ScopedSession,
  caseId: string,
  now: Date,
  result: DailyResult,
): Promise<void> {
  const [row] = await s.tx
    .select()
    .from(exitCases)
    .where(eq(exitCases.id, caseId))
    .for('update', { skipLocked: true });
  if (!row || row.stage !== 'left' || row.accessState !== 'former') return;
  const today = await orgToday(s.tx, s.actor.orgId, now);
  if (!row.accessUntil || row.accessUntil >= today) return;
  const userId = await personUser(s, row.personId);
  let stillStaff = await hasOtherJob(s, row, today);
  let record = row.accessRecord;
  if (userId && !stillStaff) {
    const out = await changeExitAccess(s.tx, s.actor, {
      mode: 'disable',
      userId,
      formerRoleKey: FORMER_ROLE,
      today,
    });
    stillStaff = out.stillStaff;
    record = mergeAccessRecord(record, out.record);
  }
  const after = stillStaff
    ? { accessState: 'staff', accessUntil: null, accessProblem: 'still_employed' as const }
    : { accessState: 'disabled', accessProblem: null };
  await updateCase(s, row, { ...after, accessRecord: record });
  await event(s, row, stillStaff ? 'access_kept' : 'access_ended', { restricted: true });
  await s.audit({
    action: stillStaff ? 'offboarding.exit.access_kept' : 'offboarding.exit.access_ended',
    entityType: AUDIT.case,
    entityId: row.id,
    before: { accessState: 'former' },
    after: { accessState: after.accessState },
  });
  if (!stillStaff) result.disabled += 1;
}

/** Disables the logins whose former-employee access has run out. */
async function disableDue(db: Database, orgId: string, now: Date, result: DailyResult) {
  const due = await withScope(db, systemActor(orgId), async (s) => {
    const today = await orgToday(s.tx, orgId, now);
    return s.tx
      .select({ id: exitCases.id })
      .from(exitCases)
      .where(
        and(
          eq(exitCases.orgId, orgId),
          eq(exitCases.stage, 'left'),
          eq(exitCases.accessState, 'former'),
          lt(exitCases.accessUntil, today),
        ),
      );
  });
  for (const { id } of due) {
    try {
      await withScope(db, systemActor(orgId), (s) => disableOne(s, id, now, result));
    } catch (error) {
      result.failed += 1;
      console.warn(`[offboarding] disable failed: ${(error as Error).name}`);
      await recordFailure(db, orgId, id, 'not_closed');
    }
  }
}

/** Contract ends and retirements inside the lead time, proposed once each. */
async function proposeDue(db: Database, orgId: string, now: Date, result: DailyResult) {
  await withScope(db, systemActor(orgId), async (s) => {
    const today = await orgToday(s.tx, orgId, now);
    const policy = await policyOn(s, today);
    const horizon = addDays(today, policy.proposalLeadDays);
    const contracts = await s.tx.execute<{
      employment_id: string;
      person_id: string;
      end: string;
    }>(sql`
      select e.id as employment_id, e.person_id, c.contract_end_date::text as "end"
        from joining_conversions c
        join employments e on e.id = c.employment_id and e.org_id = c.org_id
       where c.org_id = ${orgId}::uuid and c.status = 'converted'
         and c.contract_end_date between ${today}::date and ${horizon}::date
         and e.end_date is null and e.continued_by_employment_id is null`);
    const births = await s.tx.execute<{
      employment_id: string;
      person_id: string;
      dob: string;
    }>(sql`
      select e.id as employment_id, e.person_id, d.date_of_birth::text as dob
        from employments e
        join person_details d on d.person_id = e.person_id and d.org_id = e.org_id
       where e.org_id = ${orgId}::uuid and e.end_date is null
         and e.continued_by_employment_id is null and d.date_of_birth is not null`);
    const wanted: { employmentId: string; personId: string; reason: string; date: string }[] = [
      ...contracts.rows.map((r) => ({
        employmentId: r.employment_id,
        personId: r.person_id,
        reason: 'end_of_contract',
        date: r.end,
      })),
    ];
    for (const r of births.rows) {
      const birthday = birthdayAt(r.dob, policy.retirementAge);
      const date = policy.retirementOn === 'month_end' ? monthEnd(birthday) : birthday;
      if (date >= today && date <= horizon)
        wanted.push({
          employmentId: r.employment_id,
          personId: r.person_id,
          reason: 'retirement',
          date,
        });
    }
    for (const w of wanted) {
      if (await liveCaseOf(s, w.employmentId)) continue;
      const job = await liveJob(s, w.personId, today).catch(() => null);
      if (!job || job.employmentId !== w.employmentId) continue;
      const inserted = await s.tx
        .insert(exitCases)
        .values({
          orgId,
          personId: w.personId,
          employmentId: w.employmentId,
          personUserId: await personUser(s, w.personId),
          reason: w.reason,
          origin: 'proposed',
          stage: 'proposed',
          raisedOn: today,
          noticeRequiredDays: 0,
          noticeStart: today,
          proposedLastDay: w.date,
          legalEntityId: job.legalEntityId,
          departmentId: job.departmentId,
          proposalKey: `${w.reason}:${w.employmentId}:${w.date}`,
        })
        .onConflictDoNothing()
        .returning();
      if (inserted[0]) {
        await event(s, inserted[0], 'proposed');
        result.proposed += 1;
      }
    }
  });
}

export async function runOffboardingDaily(
  db: Database,
  options: { now?: Date } = {},
): Promise<DailyResult> {
  const now = options.now ?? clockNow();
  const result: DailyResult = { left: 0, reinstated: 0, disabled: 0, proposed: 0, failed: 0 };
  await eachOrg(db, (orgId) => reinstateDue(db, orgId, result), result);
  await eachOrg(db, (orgId) => leaveDue(db, orgId, now, result), result);
  await eachOrg(db, (orgId) => disableDue(db, orgId, now, result), result);
  await eachOrg(db, (orgId) => proposeDue(db, orgId, now, result), result);
  return result;
}
