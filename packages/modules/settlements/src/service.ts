import { and, asc, eq, inArray, isNotNull } from '@solarhr/db/orm';
import { employmentDetails, employments } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { trustedSession } from './context';

/*
 * The first day of a person's continuous service, for gratuity, bonus and settlement service. An
 * employment row's start date is not that: after a seat transfer the live row starts in the new
 * seat (WP-55). Service starts on the date of joining recorded in the people module's employment
 * details; when none is recorded, on the person's earliest employment row. One function, so it can
 * be swapped for WP-55's helper when that lands. Read as trusted code after the caller's checks.
 */
export async function serviceStarts(
  s: ScopedSession,
  personIds: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(personIds)];
  if (ids.length === 0) return out;
  const t = trustedSession(s);
  const rows = await t.tx
    .select({ personId: employments.personId, start: employments.startDate })
    .from(employments)
    .where(and(eq(employments.orgId, s.actor.orgId), inArray(employments.personId, ids)))
    .orderBy(asc(employments.startDate));
  for (const r of rows) if (!out.has(r.personId)) out.set(r.personId, r.start);
  const joined = await t.tx
    .select({ personId: employments.personId, doj: employmentDetails.dateOfJoining })
    .from(employmentDetails)
    .innerJoin(employments, eq(employments.id, employmentDetails.employmentId))
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        inArray(employments.personId, ids),
        isNotNull(employmentDetails.dateOfJoining),
      ),
    )
    .orderBy(asc(employmentDetails.dateOfJoining));
  const seen = new Set<string>();
  for (const j of joined) {
    if (seen.has(j.personId) || !j.doj) continue;
    seen.add(j.personId);
    out.set(j.personId, j.doj);
  }
  return out;
}

export async function serviceStartOf(s: ScopedSession, personId: string): Promise<string | null> {
  return (await serviceStarts(s, [personId])).get(personId) ?? null;
}
