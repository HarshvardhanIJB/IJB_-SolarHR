import { ConflictError, type ScopedSession } from '@solarhr/core';
import { settleFor } from './apply';
import { AUDIT } from './constants';
import { requireInScope } from './cases';
import { requireUser } from './context';
import { caseRow, event, personUser } from './load';
import { offboardingPermissions as p } from './permissions';
import type { Release } from './pure/notice';

/**
 * Opens the settlement of an approved exit again after it could not be opened at approval (the
 * case shows why), with what the case knows. Needs `offboarding.case.raise` in scope.
 */
export async function reopenSettlementFor(s: ScopedSession, caseId: string): Promise<void> {
  requireUser(s);
  const row = await caseRow(s, caseId, { lock: true });
  await requireInScope(s, row, p['offboarding.case.raise']);
  if ((await personUser(s, row.personId)) === s.actor.userId)
    throw new ConflictError('errors.offboarding.ownExit');
  if (!['approved', 'left'].includes(row.stage) || !row.approvedLastDay)
    throw new ConflictError('errors.offboarding.notApproved');
  if (row.settlementId) throw new ConflictError('errors.offboarding.settlementOpen');
  const after = await settleFor(s, row, row.approvedLastDay, row.release as Release);
  if (!after.settlementId)
    throw new ConflictError(after.settlementProblem ?? 'errors.offboarding.settlementFailed');
  await event(s, row, 'settlement_opened');
  await s.audit({
    action: 'offboarding.settlement.opened',
    entityType: AUDIT.case,
    entityId: row.id,
    after: { settlementId: after.settlementId },
  });
}
