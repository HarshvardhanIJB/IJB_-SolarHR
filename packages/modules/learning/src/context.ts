import { and, eq, inArray } from '@solarhr/db/orm';
import { documentVersions, orgs, people } from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ScopedSession,
  SensitiveContentError,
  businessDate,
  getFieldCipher,
  getSubjectResolver,
  grantsFor,
  hasPermission,
  notify,
  scopeOrder,
  systemActor,
  writeAudit,
  type NotifyInput,
} from '@solarhr/core';
import { requestDownload, type DocumentDeps } from '@solarhr/core/documents';
import { continuousServiceStarts, indexNodes, loadNodes, managerOfNode } from '@solarhr/module-org';
import { personCondition } from '@solarhr/module-people';
import { now as clockNow } from './clock';
import type { Member } from './pure';

/** The system session on the caller's transaction, for reads and writes the caller may not make. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());

export async function orgTimezone(s: ScopedSession): Promise<string> {
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return org?.timezone ?? 'Asia/Kolkata';
}

/** The organisation's date now (never the browser's, never UTC). */
export async function orgToday(s: ScopedSession, at?: Date): Promise<string> {
  return businessDate(await orgTimezone(s), at ?? clockNow());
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
  if (!own) throw new NotFoundError('errors.learning.noPerson');
  return own;
}

export function requirePermission(s: ScopedSession, permission: string): void {
  if (!hasPermission(s.actor, permission)) throw new AccessDeniedError();
}

/** The widest scope the actor holds a permission in (`null` when they lack it). */
export function widestScope(
  s: ScopedSession,
  permission: string,
): (typeof scopeOrder)[number] | null {
  let best = -1;
  for (const grant of grantsFor(s.actor, permission)) {
    best = Math.max(best, scopeOrder.indexOf(grant.scopeType));
  }
  return best < 0 ? null : scopeOrder[best]!;
}

/**
 * Catalogues, rules, settings and the sessions desk are the whole company's: a grant for one legal
 * entity or department does not open them.
 */
export const holdsOrgWide = (s: ScopedSession, permission: string): boolean =>
  widestScope(s, permission) === 'all';

export function requireOrgWide(s: ScopedSession, permission: string): void {
  if (!holdsOrgWide(s, permission)) throw new AccessDeniedError();
}

/** True when the permission reaches further than the actor's own record. */
export function holdsWide(s: ScopedSession, permission: string): boolean {
  const scope = widestScope(s, permission);
  return scope !== null && scope !== 'self';
}

/** Every person the actor may reach with `permission`, as id → name. Empty without the permission. */
export async function peopleInScope(
  s: ScopedSession,
  permission: string,
): Promise<Map<string, string>> {
  if (!hasPermission(s.actor, permission)) return new Map();
  const condition = await personCondition(s, permission);
  const rows = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(condition, eq(people.active, true)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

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

/** Out of scope is "not found", so that existence does not leak. */
export async function requireInScope(
  s: ScopedSession,
  personId: string,
  permission: string,
): Promise<void> {
  requirePermission(s, permission);
  if (!(await inScope(s, personId, permission))) throw new NotFoundError();
}

/** The person themself, or somebody who may reach them with `permission`. */
export async function requireOwnOrInScope(
  s: ScopedSession,
  personId: string,
  permission: string,
): Promise<{ own: boolean }> {
  const own = await ownPersonOrNull(s);
  if (own?.personId === personId) return { own: true };
  // Lacking the permission altogether answers the same as being out of scope.
  if (!(await inScope(s, personId, permission))) throw new NotFoundError();
  return { own: false };
}

/** Everyone below the actor in the reporting line now (the actor is not in it). */
export async function lineOfActor(s: ScopedSession): Promise<Set<string>> {
  const self = new Set(await getSubjectResolver().self({ db: s.tx, actor: s.actor }));
  const team = await getSubjectResolver().team({ db: s.tx, actor: s.actor });
  return new Set(team.filter((id) => !self.has(id)));
}

/** Someone holding a seat on the date, with what rules, lists and reminders need to know. */
export interface SeatedPerson extends Member {
  name: string;
  userId: string | null;
  title: string;
  managerPersonId: string | null;
  managerUserId: string | null;
}

export async function seatedPeople(
  s: ScopedSession,
  asOf: string,
): Promise<Map<string, SeatedPerson>> {
  const nodes = await loadNodes(s.tx, s.actor.orgId, asOf);
  const index = indexNodes(nodes);
  const held = nodes.filter((n) => n.holder);
  const starts = await continuousServiceStarts(
    s.tx,
    s.actor.orgId,
    held.map((n) => n.holder!.employmentId),
  );
  const out = new Map<string, SeatedPerson>();
  for (const node of held) {
    const holder = node.holder!;
    const manager = managerOfNode(index, node.positionId).manager?.holder ?? null;
    out.set(holder.personId, {
      personId: holder.personId,
      name: holder.fullName,
      userId: holder.userId,
      title: node.title,
      positionId: node.positionId,
      gradeId: node.gradeId,
      departmentId: node.departmentId,
      locationId: node.locationId,
      legalEntityId: node.legalEntityId,
      serviceStart: starts.get(holder.employmentId) ?? holder.startDate,
      managerPersonId: manager?.personId ?? null,
      managerUserId: manager?.userId ?? null,
    });
  }
  return out;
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

/** The audit entry of a change (ids, names of things and dates; never a score or a comment). */
export async function audit(
  s: ScopedSession,
  action: string,
  entityType: string,
  entityId: string,
  metadata?: Record<string, unknown>,
): Promise<void> {
  await writeAudit(s.tx, s.actor, {
    action,
    entityType,
    entityId,
    ...(metadata ? { metadata } : {}),
  });
}

/**
 * Tells somebody. A training or certificate name a person typed could look like something the
 * notification guard refuses; the message then goes with a neutral word instead of failing the job.
 */
export async function send(s: ScopedSession, input: NotifyInput): Promise<void> {
  try {
    await s.tx.transaction((inner) =>
      notify(new ScopedSession(inner, s.actor, getFieldCipher()), input),
    );
  } catch (error) {
    if (!(error instanceof SensitiveContentError)) throw error;
    const vars = Object.fromEntries(Object.keys(input.vars).map((key) => [key, '…']));
    await notify(s, { ...input, vars });
  }
}

/**
 * A download of the file as this module filed it: its first version. The person a document is about
 * may add versions through the documents screens; those are not what was confirmed or issued.
 */
export async function originalFile(s: ScopedSession, documentId: string, deps: DocumentDeps = {}) {
  const [first] = await s.tx
    .select({ id: documentVersions.id })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.orgId, s.actor.orgId),
        eq(documentVersions.documentId, documentId),
        eq(documentVersions.versionNo, 1),
      ),
    );
  if (!first) throw new NotFoundError();
  return requestDownload(s, documentId, { versionId: first.id }, deps);
}
