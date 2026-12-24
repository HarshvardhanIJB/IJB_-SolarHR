import { and, eq } from '@solarhr/db/orm';
import {
  departments,
  employments,
  grades,
  legalEntities,
  locations,
  people,
  positionVersions,
  positions,
} from '@solarhr/db';
import type { Actor } from '@solarhr/core';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { addEmployeeLogin } from '@solarhr/module-period-close/testing';
import { seedEngagement } from './seed';

export { addEmployeeLogin, grantRole } from '@solarhr/module-period-close/testing';

export const seedEngagementForTest = (t: Pick<SeededTestDatabase, 'client' | 'orgId'>) =>
  seedEngagement(t.client.db, t.orgId);

export interface CrewMember {
  personId: string;
  name: string;
  departmentId: string;
  gradeId: string;
  actor: Actor;
}

export interface Crew {
  departments: Record<string, string>;
  members: Record<string, CrewMember[]>;
}

/**
 * Invented departments with a seat and a login per person, for tests of audiences and group sizes.
 * `shape` gives per department the grade code of each of its people; the first of a department
 * leads it, and the others report to them.
 */
export async function createCrew(
  t: Pick<SeededTestDatabase, 'client' | 'orgId' | 'id'>,
  prefix: string,
  shape: Record<string, string[]>,
  /** How a person gets a login (browser tests make their own). */
  login: (person: { name: string; personId: string }) => Promise<Actor> = (person) =>
    addEmployeeLogin(t, person),
): Promise<Crew> {
  const db = t.client.db;
  const orgId = t.orgId;
  const [location] = await db
    .select({ id: locations.id })
    .from(locations)
    .where(eq(locations.orgId, orgId))
    .orderBy(locations.code)
    .limit(1);
  const [entity] = await db
    .select({ id: legalEntities.id })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, orgId))
    .orderBy(legalEntities.code)
    .limit(1);
  const crew: Crew = { departments: {}, members: {} };
  let n = 0;
  for (const [key, gradeCodes] of Object.entries(shape)) {
    const [department] = await db
      .insert(departments)
      .values({ orgId, code: `${prefix}-${key}`, name: `${prefix} ${key}` })
      .returning({ id: departments.id });
    crew.departments[key] = department!.id;
    crew.members[key] = [];
    let lead: string | null = null;
    for (const [i, code] of gradeCodes.entries()) {
      n += 1;
      const [grade] = await db
        .select({ id: grades.id })
        .from(grades)
        .where(and(eq(grades.orgId, orgId), eq(grades.code, code)));
      const name = `${prefix} ${key} person ${i + 1}`;
      const [position] = await db
        .insert(positions)
        .values({ orgId, code: `${prefix}-${String(n).padStart(4, '0')}` })
        .returning({ id: positions.id });
      await db.insert(positionVersions).values({
        orgId,
        positionId: position!.id,
        effectiveFrom: '2020-01-01',
        status: 'active',
        title: 'Technician',
        departmentId: department!.id,
        gradeId: grade!.id,
        legalEntityId: entity!.id,
        locationId: location!.id,
        reportsToPositionId: lead,
        changeReason: 'Invented crew',
      });
      lead ??= position!.id;
      const [person] = await db
        .insert(people)
        .values({ orgId, fullName: name })
        .returning({ id: people.id });
      await db.insert(employments).values({
        orgId,
        personId: person!.id,
        positionId: position!.id,
        startDate: '2020-01-01',
      });
      crew.members[key]!.push({
        personId: person!.id,
        name,
        departmentId: department!.id,
        gradeId: grade!.id,
        actor: await login({ name, personId: person!.id }),
      });
    }
  }
  return crew;
}
