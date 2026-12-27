import { z } from 'zod';
import { and, asc, desc, eq, gte, inArray, lt, sql } from '@solarhr/db/orm';
import { absenceCases, attendanceDailyRecords, people, ABSENCE_LIVE_STAGES } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { ABSENCE_AUDIT } from '../constants';
import { can, myPersonId, orgToday, requireUser, trustedSession } from '../context';
import { liveCaseOf, liveJob, liveJobsOf } from '../load';
import { offboardingPermissions as p } from '../permissions';
import { currentSpell } from '../pure/absence';
import { addDays } from '../pure/dates';
import { absencePolicyOn } from './policy';
import {
  absenceEvent,
  absenceResource,
  LOOKBACK_DAYS,
  personLogin,
  requireKnownDays,
  spellDays,
  UnknownDaysError,
} from './shared';

/*
 * Opening a case: from the absence alert or by hand, for a person who has been absent without leave
 * for at least the working days the company's policy asks, on the attendance records as they stand.
 */

/** A run of absences whose latest day is older than this is no longer offered. */
const RECENT_DAYS = 60;

export const openAbsenceInput = z.object({
  personId: z.uuid(),
  source: z.enum(['alert', 'manual']).default('manual'),
});

export async function openAbsenceCase(
  s: ScopedSession,
  raw: z.input<typeof openAbsenceInput>,
): Promise<{ id: string }> {
  const input = openAbsenceInput.parse(raw);
  const userId = requireUser(s);
  if (!can(s, p['offboarding.absence.open'])) throw new AccessDeniedError();
  const today = await orgToday(s.tx, s.actor.orgId);
  const job = await liveJob(s, input.personId, today);
  const scope = {
    orgId: s.actor.orgId,
    legalEntityId: job.legalEntityId,
    departmentId: job.departmentId,
    personId: input.personId,
  };
  if (!(await s.allows(absenceResource, p['offboarding.absence.open'], scope)))
    throw new NotFoundError();
  if ((await personLogin(s, input.personId)) === userId)
    throw new ConflictError('errors.offboarding.ownAbsence');
  if (job.endDate) throw new ConflictError('errors.offboarding.alreadyLeaving');
  const exit = await liveCaseOf(s, job.employmentId);
  if (exit && (exit.stage === 'approved' || exit.stage === 'left'))
    throw new ConflictError('errors.offboarding.alreadyLeaving');

  const policy = await absencePolicyOn(s, today);
  const spell = currentSpell(await spellDays(s, input.personId, today));
  if (!spell || spell.workingDays < policy.openAfterDays) {
    // Cut short by a day nothing is on record for: say that, not that they have not been away.
    if (spell?.unknownOn)
      throw new UnknownDaysError('errors.offboarding.daysUnknown', [spell.unknownOn]);
    throw new ValidationError('errors.offboarding.notAbsentLongEnough');
  }
  if (!spell.lastAttendedOn) throw new ValidationError('errors.offboarding.noAttendedDay');
  // A passed day with no record is not a day away: none may sit inside the run a case is opened on.
  await requireKnownDays(s, input.personId, spell.absentFrom, addDays(today, -1));

  let row;
  try {
    [row] = await trustedSession(s)
      .tx.insert(absenceCases)
      .values({
        orgId: s.actor.orgId,
        personId: input.personId,
        employmentId: job.employmentId,
        source: input.source,
        openedOn: today,
        openedBy: userId,
        lastAttendedOn: spell.lastAttendedOn,
        absentFrom: spell.absentFrom,
        noticePlan: policy.plan,
        policyVersionId: policy.versionId,
        // Copied here: a later change of policy moves nothing about this case.
        terms: policy.terms,
        legalEntityId: job.legalEntityId,
        departmentId: job.departmentId,
        createdBy: userId,
        updatedBy: userId,
      })
      .returning();
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause;
    if (cause?.code === '23505') throw new ConflictError('errors.offboarding.absenceOpen');
    throw error;
  }
  await absenceEvent(s, row!, 'opened');
  await s.audit({
    action: 'offboarding.absence.opened',
    entityType: ABSENCE_AUDIT,
    entityId: row!.id,
    after: {
      stage: 'open',
      source: input.source,
      lastAttendedOn: spell.lastAttendedOn,
      absentFrom: spell.absentFrom,
    },
  });
  return { id: row!.id };
}

export interface AbsenceCandidate {
  personId: string;
  personName: string;
  absentFrom: string;
  workingDays: number;
  /** The latest day with a record. */
  asOf: string;
}

/**
 * People who are away long enough by the absence policy's own threshold, as the attendance records
 * stand, and have no open case. No setting of the leave module's warnings enters into it. No policy
 * to judge "long enough" by is a stated answer, never "nobody is absent"; any other failure is an
 * error.
 */
export async function absenceCandidates(
  s: ScopedSession,
): Promise<{ noPolicy: boolean; rows: AbsenceCandidate[] }> {
  if (!can(s, p['offboarding.absence.open'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const today = await orgToday(s.tx, s.actor.orgId);
  let policy;
  try {
    policy = await absencePolicyOn(s, today);
  } catch (error) {
    if ((error as { code?: string }).code !== 'errors.offboarding.noAbsencePolicy') throw error;
    return { noPolicy: true, rows: [] };
  }
  // Whoever has that many absent days lately may be in such a run; the spell says who is.
  const absent = await t.tx
    .select({ personId: attendanceDailyRecords.personId, name: people.fullName })
    .from(attendanceDailyRecords)
    .innerJoin(people, eq(people.id, attendanceDailyRecords.personId))
    .where(
      and(
        eq(attendanceDailyRecords.orgId, s.actor.orgId),
        eq(attendanceDailyRecords.status, 'absent'),
        gte(attendanceDailyRecords.workDate, addDays(today, -LOOKBACK_DAYS)),
        lt(attendanceDailyRecords.workDate, today),
      ),
    )
    .groupBy(attendanceDailyRecords.personId, people.fullName)
    .having(
      sql`count(*) >= ${policy.openAfterDays}
        and max(${attendanceDailyRecords.workDate}) >= ${addDays(today, -RECENT_DAYS)}`,
    )
    .orderBy(desc(sql`max(${attendanceDailyRecords.workDate})`), asc(people.fullName));
  if (absent.length === 0) return { noPolicy: false, rows: [] };
  const open = await t.tx
    .select({ personId: absenceCases.personId })
    .from(absenceCases)
    .where(
      and(
        eq(absenceCases.orgId, s.actor.orgId),
        inArray(absenceCases.stage, [...ABSENCE_LIVE_STAGES]),
      ),
    );
  const seen = new Set(open.map((o) => o.personId));
  const own = await myPersonId(s);
  if (own) seen.add(own);
  const others = absent.filter((a) => !seen.has(a.personId));
  const jobs = await liveJobsOf(
    s,
    others.map((a) => a.personId),
    today,
  );
  const out: AbsenceCandidate[] = [];
  for (const person of others) {
    const job = jobs.get(person.personId);
    // Gone, or already leaving: there is no case to open.
    if (!job || job.endDate) continue;
    const visible = await s.allows(absenceResource, p['offboarding.absence.open'], {
      orgId: s.actor.orgId,
      legalEntityId: job.legalEntityId,
      departmentId: job.departmentId,
      personId: person.personId,
    });
    if (!visible) continue;
    const spell = currentSpell(await spellDays(s, person.personId, today));
    if (!spell || spell.workingDays < policy.openAfterDays) continue;
    out.push({
      personId: person.personId,
      personName: person.name,
      absentFrom: spell.absentFrom,
      workingDays: spell.workingDays,
      asOf: spell.asOf,
    });
  }
  return { noPolicy: false, rows: out };
}
