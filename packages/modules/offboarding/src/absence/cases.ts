import { z } from 'zod';
import { and, desc, eq, gte, inArray } from '@solarhr/db/orm';
import { absenceCases, leaveAbsenceAlerts, people, ABSENCE_LIVE_STAGES } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { ABSENCE_AUDIT } from '../constants';
import { can, myPersonId, orgToday, requireUser, trustedSession } from '../context';
import { liveCaseOf, liveJob } from '../load';
import { offboardingPermissions as p } from '../permissions';
import { currentSpell } from '../pure/absence';
import { addDays } from '../pure/dates';
import { absencePolicyOn } from './policy';
import { absenceEvent, absenceResource, personLogin, spellDays, UnknownDaysError } from './shared';

/*
 * Opening a case: from the absence alert or by hand, for a person who has been absent without leave
 * for at least the working days the company's policy asks, on the attendance records as they stand.
 */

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
 * People the absence alert named who are still away long enough and have no open case. No policy to
 * judge "long enough" by is a stated answer, never "nobody is absent"; any other failure is an
 * error.
 */
export async function absenceCandidates(
  s: ScopedSession,
): Promise<{ noPolicy: boolean; rows: AbsenceCandidate[] }> {
  if (!can(s, p['offboarding.absence.open'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const today = await orgToday(s.tx, s.actor.orgId);
  const alerts = await t.tx
    .select({
      personId: leaveAbsenceAlerts.personId,
      name: people.fullName,
      legalEntityId: leaveAbsenceAlerts.legalEntityId,
      departmentId: leaveAbsenceAlerts.departmentId,
    })
    .from(leaveAbsenceAlerts)
    .innerJoin(people, eq(people.id, leaveAbsenceAlerts.personId))
    .where(
      and(
        eq(leaveAbsenceAlerts.orgId, s.actor.orgId),
        gte(leaveAbsenceAlerts.toDate, addDays(today, -60)),
      ),
    )
    .orderBy(desc(leaveAbsenceAlerts.toDate));
  let policy;
  try {
    policy = await absencePolicyOn(s, today);
  } catch (error) {
    if ((error as { code?: string }).code !== 'errors.offboarding.noAbsencePolicy') throw error;
    return { noPolicy: true, rows: [] };
  }
  if (alerts.length === 0) return { noPolicy: false, rows: [] };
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
  const out: AbsenceCandidate[] = [];
  for (const alert of alerts) {
    if (seen.has(alert.personId)) continue;
    seen.add(alert.personId);
    const visible = await s.allows(absenceResource, p['offboarding.absence.open'], {
      orgId: s.actor.orgId,
      legalEntityId: alert.legalEntityId,
      departmentId: alert.departmentId,
      personId: alert.personId,
    });
    if (!visible) continue;
    const spell = currentSpell(await spellDays(s, alert.personId, today));
    if (!spell || spell.workingDays < policy.openAfterDays) continue;
    out.push({
      personId: alert.personId,
      personName: alert.name,
      absentFrom: spell.absentFrom,
      workingDays: spell.workingDays,
      asOf: spell.asOf,
    });
  }
  return { noPolicy: false, rows: out };
}
