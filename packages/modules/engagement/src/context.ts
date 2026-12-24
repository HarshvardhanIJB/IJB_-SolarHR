import { asc, eq } from '@solarhr/db/orm';
import { departments, grades, locations, orgs, people } from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ScopedSession,
  businessDate,
  getFieldCipher,
  getSubjectResolver,
  grantsFor,
  hasPermission,
  systemActor,
  type Actor,
} from '@solarhr/core';
import { loadNodes } from '@solarhr/module-org';
import { now as clockNow } from './clock';
import type { Placed } from './pure/audience';

/** The system session on the caller's transaction, for reads and writes the caller may not make. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());

/** Turns instants into the organisation's dates, reading its time zone once. */
export async function orgDays(s: ScopedSession): Promise<(at: Date) => string> {
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  const zone = org?.timezone ?? 'Asia/Kolkata';
  return (at) => businessDate(zone, at);
}

/** The organisation's date now (never the browser's, never UTC). */
export async function orgToday(s: ScopedSession, at?: Date): Promise<string> {
  return (await orgDays(s))(at ?? clockNow());
}

export function requirePermission(actor: Actor, permission: string): void {
  if (!hasPermission(actor, permission)) throw new AccessDeniedError();
}

export interface Person extends Placed {
  personId: string;
  userId: string | null;
  name: string;
  title: string;
}

/** Everyone who works here on a date, with what an audience is chosen by. */
export async function peopleOn(s: ScopedSession, asOf: string): Promise<Map<string, Person>> {
  const rows = await s.tx
    .select({ id: grades.id, rank: grades.rank })
    .from(grades)
    .where(eq(grades.orgId, s.actor.orgId));
  const rank = new Map(rows.map((g) => [g.id, g.rank]));
  const nodes = await loadNodes(s.tx, s.actor.orgId, asOf);
  const out = new Map<string, Person>();
  for (const node of nodes) {
    if (!node.holder) continue;
    out.set(node.holder.personId, {
      personId: node.holder.personId,
      userId: node.holder.userId,
      name: node.holder.fullName,
      title: node.title,
      departmentId: node.departmentId,
      locationId: node.locationId,
      gradeId: node.gradeId,
      gradeRank: rank.get(node.gradeId) ?? Number.MAX_SAFE_INTEGER,
      legalEntityId: node.legalEntityId,
      joinedOn: node.holder.startDate,
    });
  }
  return out;
}

/** The person linked to the signed-in login, if they work here today. */
export async function meOrNull(s: ScopedSession, everyone: Map<string, Person>) {
  if (!s.actor.userId) return null;
  return [...everyone.values()].find((p) => p.userId === s.actor.userId) ?? null;
}

export async function me(s: ScopedSession, everyone: Map<string, Person>): Promise<Person> {
  const own = await meOrNull(s, everyone);
  if (!own) throw new NotFoundError('errors.engagement.noPerson');
  return own;
}

/** Names of people by id, whether or not they still work here. */
export async function personNames(s: ScopedSession): Promise<Map<string, string>> {
  const rows = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(eq(people.orgId, s.actor.orgId));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** True when the permission is held for the whole organisation, not one company or department. */
export function holdsOrgWide(actor: Actor, permission: string): boolean {
  return grantsFor(actor, permission).some((g) => g.scopeType === 'all');
}

/**
 * For what concerns the whole organisation (a survey, an announcement, a company value, another
 * person's note): a grant limited to one company or department is not enough.
 */
export function requireOrgWide(actor: Actor, permission: string): void {
  if (!holdsOrgWide(actor, permission)) throw new AccessDeniedError();
}

/**
 * Whom the caller may follow up with `permission`: null means everyone. Otherwise the people inside
 * the company or department of the grant, and for a team grant their own reporting line.
 */
export async function followable(
  s: ScopedSession,
  permission: string,
): Promise<Set<string> | null> {
  const grants = grantsFor(s.actor, permission);
  if (grants.length === 0) throw new AccessDeniedError();
  if (holdsOrgWide(s.actor, permission)) return null;
  const out = new Set<string>();
  if (grants.some((g) => g.scopeType === 'team')) {
    for (const id of await getSubjectResolver().team({ db: s.tx, actor: s.actor })) out.add(id);
  }
  if (grants.some((g) => g.scopeType === 'entity' || g.scopeType === 'department')) {
    for (const person of (await peopleOn(s, await orgToday(s))).values()) {
      const covered = grants.some(
        (g) =>
          (g.scopeType === 'entity' && g.scopeRef === person.legalEntityId) ||
          (g.scopeType === 'department' && g.departmentIds.includes(person.departmentId)),
      );
      if (covered) out.add(person.personId);
    }
  }
  return out;
}

export interface AudienceOptions {
  departments: { id: string; name: string }[];
  locations: { id: string; name: string }[];
  grades: { id: string; name: string }[];
  legalEntities: { id: string; name: string }[];
}

export async function placeNames(s: ScopedSession) {
  const orgId = s.actor.orgId;
  const d = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.orgId, orgId))
    .orderBy(asc(departments.name));
  const l = await s.tx
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(eq(locations.orgId, orgId))
    .orderBy(asc(locations.name));
  return { departments: d, locations: l };
}
