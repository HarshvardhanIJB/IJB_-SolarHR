import { and, asc, eq, isNotNull, isNull } from '@solarhr/db/orm';
import { legalEntities, locations, pettyCashFloats, people } from '@solarhr/db';
import { AccessDeniedError, hasPermission, type ScopedSession } from '@solarhr/core';
import { ownPersonId } from './access';
import { floatsResource } from './resources';
import { pettyCashPermissions as p } from './permissions';

/*
 * What accounts chooses from when opening a float or handing one over: the entities it manages,
 * their sites, and the people who can sign in (a custodian records and signs for themself).
 */
export async function floatOptions(s: ScopedSession) {
  const custodians = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.active, true), isNotNull(people.userId)))
    .orderBy(asc(people.fullName));
  if (!hasPermission(s.actor, p['pettycash.float.manage'])) {
    // A custodian handing over needs the names only; anybody else gets nothing.
    const me = await ownPersonId(s);
    const held = me
      ? await s.tx
          .select({ id: pettyCashFloats.id })
          .from(pettyCashFloats)
          .where(
            and(
              eq(pettyCashFloats.orgId, s.actor.orgId),
              eq(pettyCashFloats.custodianPersonId, me),
              eq(pettyCashFloats.status, 'active'),
            ),
          )
          .limit(1)
      : [];
    if (held.length === 0) throw new AccessDeniedError();
    return { entities: [], locations: [], custodians };
  }
  const entities = await s.tx
    .select({ id: legalEntities.id, code: legalEntities.code, name: legalEntities.legalName })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, s.actor.orgId), isNull(legalEntities.closedOn)))
    .orderBy(asc(legalEntities.code));
  const managed = [];
  for (const entity of entities) {
    const row = { orgId: s.actor.orgId, legalEntityId: entity.id, custodianPersonId: null };
    if (await s.allows(floatsResource, p['pettycash.float.manage'], row)) managed.push(entity);
  }
  const sites = await s.tx
    .select({
      id: locations.id,
      name: locations.name,
      legalEntityId: locations.legalEntityId,
    })
    .from(locations)
    .where(and(eq(locations.orgId, s.actor.orgId), isNull(locations.closedOn)))
    .orderBy(asc(locations.name));
  return { entities: managed, locations: sites, custodians };
}
