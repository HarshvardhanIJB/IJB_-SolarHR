import { assetPermissions, openClearance } from '@solarhr/module-assets';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  type ScopedSession,
} from '@solarhr/core';
import { can, requireUser } from './context';
import { caseRow } from './load';
import { levelOf } from './read';

/*
 * The asset clearance of an exit, opened from the exit. It is dated the exit's own last working day:
 * the register on its own takes the day of the person's present employment, or today, which after a
 * rehire is not the employment being cleared, and a recovery would follow that date to the wrong
 * settlement.
 */
export async function openExitAssetClearance(
  s: ScopedSession,
  caseId: string,
): Promise<{ personId: string }> {
  requireUser(s);
  if (!can(s, assetPermissions['assets.recovery.prepare'])) throw new AccessDeniedError();
  const row = await caseRow(s, caseId);
  if ((await levelOf(s, row)) !== 'full') throw new NotFoundError();
  if (!['approved', 'left'].includes(row.stage) || !row.approvedLastDay)
    throw new ConflictError('errors.offboarding.notApproved');
  await openClearance(s, { personId: row.personId, clearanceDate: row.approvedLastDay });
  return { personId: row.personId };
}
