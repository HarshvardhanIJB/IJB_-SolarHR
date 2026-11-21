import type { ScopedSession } from '@solarhr/core';
import { usersWithPermission } from '@solarhr/module-recruitment';
import { sessionToday } from './context';

/** Staff accounts whose role grants `permission` (any scope): who is told when a candidate replies. */
export async function usersWithPermissionIn(
  s: ScopedSession,
  permission: string,
): Promise<string[]> {
  const today = await sessionToday(s);
  const people = await usersWithPermission(s.tx, s.actor.orgId, permission, today);
  return people.map((person) => person.id);
}
