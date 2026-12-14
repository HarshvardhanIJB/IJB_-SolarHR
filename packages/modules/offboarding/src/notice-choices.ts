import { z } from 'zod';
import { AccessDeniedError, ConflictError, type ScopedSession } from '@solarhr/core';
import { PolicyMissingError, readSettlementPolicy, rulesBook } from '@solarhr/module-settlements';
import { can, requireUser } from './context';
import { offboardingPermissions as p } from './permissions';
import { releasesFor, type Release } from './pure/notice';
import { HR_REASONS } from './pure/stages';

/*
 * Which notice releases are true for an exit (review of WP-54). "Company pays in lieu" is offered
 * only where the settlement would pay it: a kind the engine pays a shortfall on, and a settlement
 * policy, in force on the last working day, with paying it switched on. Offboarding computes and
 * stores no money; it only decides which choices are true.
 */

export type InLieuState = 'offered' | 'not_for_kind' | 'policy_off' | 'no_policy';

async function inLieuState(
  s: ScopedSession,
  reason: string,
  lastDay: string,
): Promise<InLieuState> {
  if (!releasesFor(reason).includes('in_lieu')) return 'not_for_kind';
  try {
    const { policy } = readSettlementPolicy(await rulesBook(s), lastDay);
    return policy.payNoticeShortfall ? 'offered' : 'policy_off';
  } catch (error) {
    if (error instanceof PolicyMissingError) return 'no_policy';
    throw error;
  }
}

/** Refuses "in lieu" where nothing would be paid: checked at every step that records a release. */
export async function refuseUnpaidInLieu(
  s: ScopedSession,
  release: Release,
  reason: string,
  lastDay: string,
): Promise<void> {
  if (release === 'in_lieu' && (await inLieuState(s, reason, lastDay)) !== 'offered')
    throw new ConflictError('errors.offboarding.inLieuNotPaid');
}

export const noticeChoicesInput = z.object({
  reason: z.enum(HR_REASONS),
  lastDay: z.iso.date(),
});

export async function noticeChoices(
  s: ScopedSession,
  input: z.input<typeof noticeChoicesInput>,
): Promise<{ releases: Release[]; inLieu: InLieuState }> {
  requireUser(s);
  if (!can(s, p['offboarding.case.raise']) && !can(s, p['offboarding.case.approve']))
    throw new AccessDeniedError();
  const inLieu = await inLieuState(s, input.reason, input.lastDay);
  return {
    releases: releasesFor(input.reason).filter((r) => r !== 'in_lieu' || inLieu === 'offered'),
    inLieu,
  };
}
