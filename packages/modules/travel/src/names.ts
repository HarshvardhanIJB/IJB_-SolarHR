import { and, eq, inArray } from '@solarhr/db/orm';
import { people, users } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';

/** Names of logins (the person's own name when they have a record, else the account's), for trails and payment rows. */
export async function userNames(
  s: ScopedSession,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((i): i is string => Boolean(i)))];
  const out = new Map<string, string>();
  if (list.length === 0) return out;
  const accounts = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, list)));
  for (const a of accounts) out.set(a.id, a.name);
  const persons = await s.tx
    .select({ userId: people.userId, name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.userId, list)));
  for (const p of persons) if (p.userId) out.set(p.userId, p.name);
  return out;
}
