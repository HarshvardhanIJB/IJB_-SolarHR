import { and, eq, inArray } from '@solarhr/db/orm';
import { people } from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { orgTimeZone } from '@solarhr/module-attendance';
import { orgToday, trustedSession } from '@solarhr/module-leave';
import { now as clockNow } from './clock';

export { trustedSession };

export const can = (s: ScopedSession, permission: string): boolean =>
  hasPermission(s.actor, permission);

export function require_(s: ScopedSession, permission: string): void {
  if (!can(s, permission)) throw new AccessDeniedError();
}

/** The organisation's date now (never the browser's, never UTC). */
export async function today(s: ScopedSession, at?: Date): Promise<string> {
  return orgToday(s, at ?? clockNow());
}

export { orgTimeZone };

/** The person linked to the signed-in login, or null (a login with no person can still hold HR permissions). */
export async function actorPerson(
  s: ScopedSession,
): Promise<{ personId: string; fullName: string } | null> {
  if (!s.actor.userId) return null;
  const [row] = await s.tx
    .select({ id: people.id, fullName: people.fullName })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        eq(people.userId, s.actor.userId),
        eq(people.active, true),
      ),
    );
  return row ? { personId: row.id, fullName: row.fullName } : null;
}

export async function requirePerson(
  s: ScopedSession,
): Promise<{ personId: string; fullName: string }> {
  const own = await actorPerson(s);
  if (!own) throw new NotFoundError('errors.periodClose.noPerson');
  return own;
}

export async function namesOf(
  s: ScopedSession,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, [...new Set(ids)])));
  return new Map(rows.map((r) => [r.id, r.name]));
}
