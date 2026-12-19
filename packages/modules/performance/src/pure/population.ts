/*
 * Who is in a cycle: a person whose seat on the cut-off date matches the filter. An empty list does
 * not filter on that kind. Pure: the service reads the seats.
 */
export interface PopulationFilter {
  departmentIds: string[];
  gradeIds: string[];
  legalEntityIds: string[];
}

export interface SeatFacts {
  departmentId: string | null;
  gradeId: string | null;
  legalEntityId: string | null;
}

export function matchesFilter(filter: PopulationFilter, seat: SeatFacts): boolean {
  const ok = (list: readonly string[], value: string | null) =>
    list.length === 0 || (value !== null && list.includes(value));
  return (
    ok(filter.departmentIds, seat.departmentId) &&
    ok(filter.gradeIds, seat.gradeId) &&
    ok(filter.legalEntityIds, seat.legalEntityId)
  );
}

export const EMPTY_FILTER: PopulationFilter = {
  departmentIds: [],
  gradeIds: [],
  legalEntityIds: [],
};
