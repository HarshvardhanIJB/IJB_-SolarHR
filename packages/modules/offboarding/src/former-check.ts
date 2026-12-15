import { and, eq, inArray, notInArray } from '@solarhr/db/orm';
import { exitCases } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import type { FormerPaymentFinding } from '@solarhr/module-settlements';
import { casesResource, can, trustedSession } from './context';
import { offboardingPermissions as p } from './permissions';

/** The key offboarding registers its former-payment check under (processes require it by name). */
export const FORMER_PAYMENT_CHECK = 'offboarding';

/** Stages of a case that no longer says the person left that way. */
const NOT_STANDING = ['withdrawn', 'rejected', 'dismissed', 'reinstated'] as const;

/**
 * WP-39, for payroll's former-payment registry (decided): someone whose exit case is a death is never
 * paid through payroll after they left; their dues go to a nominee or heirs outside payroll. Asked
 * from the exit cases themselves, so a death whose settlement was refused, never opened or cancelled
 * still counts. A case withdrawn, rejected, dismissed or reinstated does not. `told`: the asking
 * session may read that case (its own scope); payroll and others get neutral words otherwise.
 */
export async function exitCaseFindings(
  s: ScopedSession,
  personIds: readonly string[],
): Promise<Map<string, FormerPaymentFinding>> {
  const out = new Map<string, FormerPaymentFinding>();
  if (personIds.length === 0) return out;
  const t = trustedSession(s);
  const rows = await t.tx
    .select()
    .from(exitCases)
    .where(
      and(
        eq(exitCases.orgId, t.actor.orgId),
        inArray(exitCases.personId, [...new Set(personIds)]),
        eq(exitCases.reason, 'death'),
        notInArray(exitCases.stage, [...NOT_STANDING]),
      ),
    )
    .orderBy(exitCases.id);
  for (const row of rows) {
    const told =
      can(s, p['offboarding.case.read']) &&
      (await s.allows(casesResource, p['offboarding.case.read'], row));
    const had = out.get(row.personId);
    out.set(row.personId, { reason: 'not_through_payroll', told: (had?.told ?? false) || told });
  }
  return out;
}
