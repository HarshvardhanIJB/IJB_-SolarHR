import type { ScopedSession } from '@solarhr/core';
import { departmentsResource, legalEntitiesResource, locationsResource } from '@solarhr/core';
import { listCostCentres, listGrades } from '@solarhr/module-org';
import { delegated } from './context';

/** Names of the organisation's units by id: departments, cost centres, grades, entities, locations. They hold no pay data. */
export interface UnitNames {
  departments: Map<string, string>;
  costCentres: Map<string, string>;
  grades: Map<string, string>;
  entities: Map<string, string>;
  locations: Map<string, string>;
}

export async function unitNames(s: ScopedSession): Promise<UnitNames> {
  const d = delegated(s, [
    'core.department.read',
    'core.location.read',
    'core.entity.read',
    'org.grade.read',
    'org.cost_centre.read',
  ]);
  // One after the other: every read goes through the same transaction connection.
  const departments = await d.list(departmentsResource);
  const costCentres = await listCostCentres(d);
  const grades = await listGrades(d);
  const entities = await d.list(legalEntitiesResource);
  const locations = await d.list(locationsResource);
  return {
    departments: new Map(departments.map((x) => [x.id, x.name])),
    costCentres: new Map(costCentres.map((x) => [x.id, `${x.code} ${x.name}`])),
    grades: new Map(grades.map((x) => [x.id, x.code])),
    entities: new Map(entities.map((x) => [x.id, x.legalName])),
    locations: new Map(locations.map((x) => [x.id, x.name])),
  };
}
