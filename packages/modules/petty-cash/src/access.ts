import { and, eq } from '@solarhr/db/orm';
import { orgs, people, pettyCashFloats } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ScopedSession,
  businessDate,
  getFieldCipher,
  hasPermission,
  systemActor,
} from '@solarhr/core';
import { now as clockNow } from './clock';
import { pettyCashPermissions as p } from './permissions';
import { floatsResource } from './resources';

export type FloatRow = typeof pettyCashFloats.$inferSelect;

/** The system session on the caller's transaction, for reads and writes the caller may not make. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());

/** The same session with some permissions added, for one call into core (documents). */
export function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  return new ScopedSession(
    s.tx,
    {
      ...s.actor,
      grants: [
        ...s.actor.grants,
        ...permissions.map((permission) => ({
          permission,
          scopeType: 'all' as const,
          scopeRef: null,
          departmentIds: [],
          roleKey: 'pettycash',
        })),
      ],
    },
    getFieldCipher(),
  );
}

/** The organisation's date now (never the browser's, never UTC). */
export async function orgToday(s: ScopedSession): Promise<string> {
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return businessDate(org!.timezone, clockNow());
}

/** The person linked to the signed-in login, if any. */
export async function ownPersonId(s: ScopedSession): Promise<string | null> {
  if (!s.actor.userId) return null;
  const [row] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        eq(people.userId, s.actor.userId),
        eq(people.active, true),
      ),
    );
  return row?.id ?? null;
}

/** A float the caller may see; anything else is "not found". */
export async function readableFloat(s: ScopedSession, floatId: string): Promise<FloatRow> {
  return s.get(floatsResource, floatId);
}

/** Takes the float's row lock: every write to a float's book takes it first. */
export async function lockFloat(s: ScopedSession, floatId: string): Promise<FloatRow> {
  const [row] = await s.tx
    .select()
    .from(pettyCashFloats)
    .where(and(eq(pettyCashFloats.orgId, s.actor.orgId), eq(pettyCashFloats.id, floatId)))
    .for('update');
  if (!row) throw new NotFoundError('errors.pettycash.notFound');
  return row;
}

export async function isCustodian(s: ScopedSession, float: FloatRow): Promise<boolean> {
  if (!hasPermission(s.actor, p['pettycash.voucher.record'])) return false;
  return (await ownPersonId(s)) === float.custodianPersonId;
}

/**
 * The float, locked, when the caller is its custodian: only the person holding the cash records a
 * voucher, closes a day or receives money, whatever else anyone may see.
 */
export async function custodianFloat(s: ScopedSession, floatId: string): Promise<FloatRow> {
  await readableFloat(s, floatId);
  const float = await lockFloat(s, floatId);
  if (!(await isCustodian(s, float))) {
    throw new AccessDeniedError('errors.pettycash.notCustodian');
  }
  if (float.status !== 'active') throw new ConflictError('errors.pettycash.floatNotOpen');
  return float;
}

export async function mayManage(s: ScopedSession, float: FloatRow): Promise<boolean> {
  return s.allows(floatsResource, p['pettycash.float.manage'], float);
}

/** The float, when the caller is accounts for its entity. */
export async function managedFloat(s: ScopedSession, floatId: string): Promise<FloatRow> {
  const float = await readableFloat(s, floatId);
  if (!(await mayManage(s, float))) throw new AccessDeniedError();
  return float;
}

export async function personNames(
  s: ScopedSession,
  ids: readonly (string | null)[],
): Promise<Map<string, { name: string; userId: string | null }>> {
  const wanted = new Set(ids.filter((v): v is string => !!v));
  if (wanted.size === 0) return new Map();
  const rows = await s.tx
    .select({ id: people.id, name: people.fullName, userId: people.userId })
    .from(people)
    .where(eq(people.orgId, s.actor.orgId));
  return new Map(
    rows.filter((r) => wanted.has(r.id)).map((r) => [r.id, { name: r.name, userId: r.userId }]),
  );
}
