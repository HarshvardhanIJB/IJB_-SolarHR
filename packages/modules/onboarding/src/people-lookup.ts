import { eq } from '@solarhr/db/orm';
import { orgs, type Executor } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { usersWithPermission } from '@solarhr/module-recruitment';
import { sessionToday } from './context';

export async function orgsName(ex: Executor, orgId: string): Promise<string> {
  const [org] = await ex.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, orgId));
  return org?.name ?? 'The company';
}

/** Staff accounts whose role grants `permission` (any scope): who is told when a case needs them. */
export async function staffWithPermission(
  s: ScopedSession,
  permission: string,
): Promise<string[]> {
  const today = await sessionToday(s);
  const people = await usersWithPermission(s.tx, s.actor.orgId, permission, today);
  return people.map((person) => person.id);
}
