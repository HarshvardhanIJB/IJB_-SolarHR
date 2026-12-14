import { and, eq, inArray } from '@solarhr/db/orm';
import { employmentDetails, exitCases } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { latestEmploymentId, updateEmploymentDetails } from '@solarhr/module-people';
import { AUDIT } from './constants';
import { can, requireUser } from './context';

/*
 * A typed exit date from before exit cases existed (or from the bulk import) still counts for
 * status, handovers and moves. Where no case owns the employment, a holder of
 * `people.employment.manage` can clear it, with a reason (audited). Where one does, only the case
 * changes it.
 */
export async function clearTypedExitDate(
  s: ScopedSession,
  input: { personId: string; reason: string },
): Promise<void> {
  requireUser(s);
  if (!can(s, 'people.employment.manage')) throw new AccessDeniedError();
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 300)
    throw new ValidationError('errors.offboarding.reasonRequired');
  const employmentId = await latestEmploymentId(s, input.personId);
  if (!employmentId) throw new NotFoundError();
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
  if (owned) throw new ConflictError('errors.offboarding.exitFromCase');
  const [details] = await s.tx
    .select({ exitDate: employmentDetails.exitDate })
    .from(employmentDetails)
    .where(
      and(
        eq(employmentDetails.orgId, s.actor.orgId),
        eq(employmentDetails.employmentId, employmentId),
      ),
    );
  if (!details?.exitDate) throw new ConflictError('errors.offboarding.noTypedExit');
  // The people service applies the permission's scope to this person.
  await updateEmploymentDetails(s, employmentId, { exitDate: null, exitReason: null });
  await s.audit({
    action: 'offboarding.typed_exit.cleared',
    entityType: AUDIT.case,
    entityId: employmentId,
    before: { exitDate: details.exitDate },
    after: { exitDate: null },
    metadata: { reason, personId: input.personId },
  });
}
