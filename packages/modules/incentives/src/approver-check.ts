import { and, eq } from '@solarhr/db/orm';
import { incentiveSchemes, people } from '@solarhr/db';
import { AccessDeniedError } from '@solarhr/core';
import { registerVersionApprovalCheck } from '@solarhr/module-rules';
import { PACK_PREFIX } from './constants';
import { seatEligible, type Kind } from './pure';
import { seatFacts } from './seats';
import { readTerms } from './spec';

/*
 * Nobody approves a scheme version that pays them: when the approver's own seat (or name) is within who
 * the version is for on the day it starts, the approval is refused and rolled back. The rule studio asks
 * this check for every version of a pack named `incentive_<code>`.
 */
let registered = false;

export function registerIncentiveApproverCheck(): void {
  if (registered) return;
  registered = true;
  registerVersionApprovalCheck(async (trusted, { version, approverId }) => {
    if (!version.packKey.startsWith(PACK_PREFIX)) return;
    const [scheme] = await trusted.tx
      .select({ kind: incentiveSchemes.kind })
      .from(incentiveSchemes)
      .where(
        and(
          eq(incentiveSchemes.orgId, trusted.actor.orgId),
          eq(incentiveSchemes.packKey, version.packKey),
        ),
      );
    if (!scheme) return;
    const terms = readTerms(scheme.kind as Kind, version.values);
    const [person] = await trusted.tx
      .select({ id: people.id })
      .from(people)
      .where(
        and(
          eq(people.orgId, trusted.actor.orgId),
          eq(people.userId, approverId),
          eq(people.active, true),
        ),
      );
    if (!person) return;
    const seat = (
      await seatFacts(trusted, [person.id], version.effectiveFrom, version.effectiveFrom)
    ).get(person.id);
    if (!seat) return;
    const named = terms.eligibility.people.includes(seat.employeeCode);
    const within = seat.segments.some((x) => seatEligible(terms.eligibility, x, seat.employeeCode));
    if (named || within) throw new AccessDeniedError('errors.incentives.stage.ownScheme');
  });
}
