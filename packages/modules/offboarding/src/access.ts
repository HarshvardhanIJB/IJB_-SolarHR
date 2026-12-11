import { and, eq, inArray, lt, sql } from '@solarhr/db/orm';
import { employments, exitCases, orgs, type Database } from '@solarhr/db';
import { changeExitAccess, systemActor, withScope, type ScopedSession } from '@solarhr/core';
import { now as clockNow } from './clock';
import { AUDIT } from './constants';
import { orgToday } from './context';
import { employmentRow, event, liveCaseOf, liveJob, personUser, updateCase } from './load';
import { markReinstated } from './reinstate';
import { employmentReopened } from './pure/stages';
import { FORMER_ROLE } from './permissions';
import { policyOn } from './policy';
import { addDays, birthdayAt, monthEnd } from './pure/dates';

/*
 * The daily offboarding work (worker `offboarding.daily`):
 *  - the day after the last working day (the organisation's date), the person's staff roles end,
 *    their sessions end and a `former_employee` role lets them read their own documents for the
 *    pack's number of days; the case is "left";
 *  - when that access runs out, the login is disabled;
 *  - contract ends and retirements within the pack's lead time are proposed to HR as cases, never
 *    approved by themselves.
 * Every account change goes through core's one audited function (`changeExitAccess`).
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

/** Moves every approved exit whose last working day has passed to "left", one case at a time. */
async function leaveDue(db: Database, orgId: string, now: Date, result: DailyResult) {
  const due = await withScope(db, systemActor(orgId), async (s) => {
    const today = await orgToday(s.tx, orgId, now);
    return s.tx
      .select({ id: exitCases.id })
      .from(exitCases)
      .where(
        and(
          eq(exitCases.orgId, orgId),
          eq(exitCases.stage, 'approved'),
          lt(exitCases.approvedLastDay, today),
        ),
      );
  });
  for (const { id } of due) {
    try {
      await withScope(db, systemActor(orgId), (s) => leaveOne(s, id, now));
      result.left += 1;
    } catch (error) {
      result.failed += 1;
      console.warn(`[offboarding] leave failed: ${(error as Error).name}`);
    }
  }
}

export async function leaveOne(s: ScopedSession, caseId: string, now: Date): Promise<void> {
  const [row] = await s.tx
    .select()
    .from(exitCases)
    .where(eq(exitCases.id, caseId))
    .for('update', { skipLocked: true });
  if (!row || row.stage !== 'approved' || !row.approvedLastDay) return;
  const today = await orgToday(s.tx, s.actor.orgId, now);
  if (row.approvedLastDay >= today) return;
  // The employment is open again (reinstated): nobody leaves, access stays as it is.
  const job = await employmentRow(s, row.employmentId);
  if (
    employmentReopened({ stage: row.stage, lastDay: row.approvedLastDay, endDate: job.endDate })
  ) {
    await markReinstated(s, row);
    return;
  }
  const policy = await policyOn(s, row.approvedLastDay);
  const accessUntil = addDays(row.approvedLastDay, Math.max(1, policy.formerAccessDays));
  const userId = await personUser(s, row.personId);
  let ended = null;
  if (userId) {
    ended = (
      await changeExitAccess(s.tx, s.actor, {
        mode: 'leave',
        userId,
        lastWorkingDay: row.approvedLastDay,
        formerRoleKey: FORMER_ROLE,
        accessUntil,
      })
    ).endedAssignments;
  }
  await updateCase(s, row, {
    stage: 'left',
    accessState: userId ? 'former' : 'staff',
    accessUntil: userId ? accessUntil : null,
    accessChangedAt: now,
    endedAssignments: ended,
  });
  await event(s, row, 'left');
  await s.audit({
    action: 'offboarding.exit.left',
    entityType: AUDIT.case,
    entityId: row.id,
    before: { stage: 'approved' },
    after: { stage: 'left', accessUntil: userId ? accessUntil : null },
  });
}

/** Cases (approved or left) whose employment is open again become `reinstated`; access stays. */
async function reinstateDue(db: Database, orgId: string, result: DailyResult) {
  await withScope(db, systemActor(orgId), async (s) => {
    const open = await s.tx
      .select({ row: exitCases, endDate: employments.endDate })
      .from(exitCases)
      .innerJoin(employments, eq(employments.id, exitCases.employmentId))
      .where(and(eq(exitCases.orgId, orgId), inArray(exitCases.stage, ['approved', 'left'])))
      .for('update', { of: exitCases, skipLocked: true });
    for (const { row, endDate } of open) {
      if (!employmentReopened({ stage: row.stage, lastDay: row.approvedLastDay, endDate }))
        continue;
      await markReinstated(s, row);
      result.reinstated += 1;
    }
  });
}

/** Disables the login of a former employee whose access window has run out. */
async function disableDue(db: Database, orgId: string, now: Date, result: DailyResult) {
  await withScope(db, systemActor(orgId), async (s) => {
    const today = await orgToday(s.tx, orgId, now);
    const due = await s.tx
      .select()
      .from(exitCases)
      .where(
        and(
          eq(exitCases.orgId, orgId),
          eq(exitCases.stage, 'left'),
          eq(exitCases.accessState, 'former'),
          lt(exitCases.accessUntil, today),
        ),
      )
      .for('update', { skipLocked: true });
    for (const row of due) {
      const userId = await personUser(s, row.personId);
      if (userId)
        await changeExitAccess(s.tx, s.actor, {
          mode: 'disable',
          userId,
          formerRoleKey: FORMER_ROLE,
        });
      await updateCase(s, row, { accessState: 'disabled' });
      await s.audit({
        action: 'offboarding.exit.access_ended',
        entityType: AUDIT.case,
        entityId: row.id,
        before: { accessState: 'former' },
        after: { accessState: 'disabled' },
      });
      result.disabled += 1;
    }
  });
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
