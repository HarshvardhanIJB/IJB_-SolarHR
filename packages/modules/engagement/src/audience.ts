import { asc, eq } from '@solarhr/db/orm';
import { grades, legalEntities } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { z } from 'zod';
import { orgToday, peopleOn, placeNames, type AudienceOptions, type Person } from './context';
import { inAudience, type Audience } from './pure/audience';

const ids = z.array(z.uuid()).max(100).default([]);

export const audienceInput = z
  .strictObject({ departmentIds: ids, locationIds: ids, gradeIds: ids, legalEntityIds: ids })
  .default({ departmentIds: [], locationIds: [], gradeIds: [], legalEntityIds: [] });

/** The people of an audience on a date. */
export function peopleIn(everyone: Map<string, Person>, audience: Audience): Person[] {
  return [...everyone.values()].filter((p) => inAudience(audience, p));
}

/** What the audience picker offers, and how many people a choice reaches. */
export async function audienceOptions(s: ScopedSession): Promise<AudienceOptions> {
  const names = await placeNames(s);
  const g = await s.tx
    .select({ id: grades.id, name: grades.code })
    .from(grades)
    .where(eq(grades.orgId, s.actor.orgId))
    .orderBy(asc(grades.rank));
  const e = await s.tx
    .select({ id: legalEntities.id, name: legalEntities.legalName })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, s.actor.orgId))
    .orderBy(asc(legalEntities.legalName));
  return { ...names, grades: g, legalEntities: e };
}

export async function audienceSize(s: ScopedSession, audience: Audience): Promise<number> {
  return peopleIn(await peopleOn(s, await orgToday(s)), audience).length;
}
