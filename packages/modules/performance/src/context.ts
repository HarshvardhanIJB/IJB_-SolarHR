import { and, eq, inArray } from '@solarhr/db/orm';
import { orgs, people } from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ScopedSession,
  businessDate,
  getFieldCipher,
  getSubjectResolver,
  grantsFor,
  hasPermission,
  scopeOrder,
  systemActor,
  type Actor,
} from '@solarhr/core';
import { indexNodes, loadNodes, managerOfNode, type PositionNode } from '@solarhr/module-org';
import { personCondition } from '@solarhr/module-people';
import { now as clockNow } from './clock';

/** The system session on the caller's transaction, for derived reads and writes the caller may not make. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());

/**
 * The caller's session with only the grants held wider than their own team: what an HR desk or an
 * administrator holds, and a line manager does not.
 */
export const deskSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(
    s.tx,
    {
      ...s.actor,
      grants: s.actor.grants.filter((g) => g.scopeType !== 'self' && g.scopeType !== 'team'),
    },
    getFieldCipher(),
  );

/** The organisation's date now (never the browser's, never UTC). */
export async function orgToday(s: ScopedSession, at?: Date): Promise<string> {
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata', at ?? clockNow());
}

export interface OwnPerson {
  personId: string;
  fullName: string;
  userId: string;
}

/** The person linked to the signed-in login, or null. */
export async function ownPersonOrNull(s: ScopedSession): Promise<OwnPerson | null> {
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
  return row ? { personId: row.id, fullName: row.fullName, userId: s.actor.userId } : null;
}

export async function ownPerson(s: ScopedSession): Promise<OwnPerson> {
  const own = await ownPersonOrNull(s);
  if (!own) throw new NotFoundError('errors.performance.noPerson');
  return own;
}

/** The widest scope the actor holds a permission in (`null` when they lack it). */
export function widestScope(actor: Actor, permission: string): (typeof scopeOrder)[number] | null {
  let best = -1;
  for (const grant of grantsFor(actor, permission)) {
    best = Math.max(best, scopeOrder.indexOf(grant.scopeType));
  }
  return best < 0 ? null : scopeOrder[best]!;
}

/** True when the permission is held wider than the actor's own record (team, department, entity, all). */
export function holdsWide(actor: Actor, permission: string): boolean {
  const scope = widestScope(actor, permission);
  return scope !== null && scope !== 'self';
}

/** Throws when the actor lacks the permission altogether. */
export function requirePermission(actor: Actor, permission: string): void {
  if (!hasPermission(actor, permission)) throw new AccessDeniedError();
}

/** True when the person is within what the actor may reach with `permission`. */
export async function inScope(
  s: ScopedSession,
  personId: string,
  permission: string,
): Promise<boolean> {
  if (!hasPermission(s.actor, permission)) return false;
  const condition = await personCondition(s, permission);
  const rows = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(condition, eq(people.id, personId)));
  return rows.length > 0;
}

/** Everyone below the actor in the reporting line now (person ids; the actor is not in it). */
export async function lineOfActor(s: ScopedSession): Promise<Set<string>> {
  const ids = await getSubjectResolver().team({ db: s.tx, actor: s.actor });
  return new Set(ids);
}

export interface SeatFacts {
  positionId: string;
  departmentId: string;
  gradeId: string;
  legalEntityId: string | null;
  managerPersonId: string | null;
}

export interface SeatBook {
  nodes: PositionNode[];
  index: Map<string, PositionNode>;
  /** Seat facts by person, for the people who hold a seat on the date. */
  byPerson: Map<string, SeatFacts>;
}

/** Everybody's seat on a date, read as the system (the reporting line is the organisation's, not a viewer's). */
export async function seatBook(s: ScopedSession, asOf: string): Promise<SeatBook> {
  const nodes = await loadNodes(s.tx, s.actor.orgId, asOf);
  const index = indexNodes(nodes);
  const byPerson = new Map<string, SeatFacts>();
  for (const node of nodes) {
    if (!node.holder) continue;
    const manager = managerOfNode(index, node.positionId).manager;
    byPerson.set(node.holder.personId, {
      positionId: node.positionId,
      departmentId: node.departmentId,
      gradeId: node.gradeId,
      legalEntityId: node.legalEntityId,
      managerPersonId: manager?.holder?.personId ?? null,
    });
  }
  return { nodes, index, byPerson };
}

/** Names of people by id (no scope: the caller has already decided the viewer may know these). */
export async function personNames(
  s: ScopedSession,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((i): i is string => Boolean(i)))];
  if (list.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, list)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** The login of a person, when they have one. */
export async function userOf(s: ScopedSession, personId: string): Promise<string | null> {
  const [row] = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId)));
  return row?.userId ?? null;
}
