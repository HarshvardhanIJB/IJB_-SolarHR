import { sum } from './money';

/*
 * Cost roll-ups: cost to company, gross, the employer's contributions and headcount by a dimension,
 * with the change from the previous period. Groups smaller than a set size are merged into one
 * "other" group, so a report never shows one person's pay. Totals do not change by merging.
 */

export interface CostGroup {
  key: string;
  label: string;
  headcount: number;
  gross: bigint;
  employerContributions: bigint;
  cost: bigint;
}

export interface CostInputRow {
  dimensionKey: string;
  gross: bigint;
  employerContributions: bigint;
  cost: bigint;
}

export const OTHER_KEY = '__other';
export const NONE_KEY = '__none';

/** Rows (one per person per run) into groups; headcount counts distinct people. */
export function rollUp(
  rows: readonly (CostInputRow & { personId: string })[],
  labelOf: (key: string) => string,
): CostGroup[] {
  const groups = new Map<string, { people: Set<string>; rows: CostInputRow[] }>();
  for (const row of rows) {
    const g = groups.get(row.dimensionKey) ?? { people: new Set(), rows: [] };
    g.people.add(row.personId);
    g.rows.push(row);
    groups.set(row.dimensionKey, g);
  }
  return [...groups.entries()]
    .map(([key, g]) => ({
      key,
      label: labelOf(key),
      headcount: g.people.size,
      gross: sum(g.rows.map((r) => r.gross)),
      employerContributions: sum(g.rows.map((r) => r.employerContributions)),
      cost: sum(g.rows.map((r) => r.cost)),
    }))
    .sort((a, b) =>
      a.cost === b.cost ? a.label.localeCompare(b.label) : a.cost > b.cost ? -1 : 1,
    );
}

/** Merges groups with fewer than `minimum` people into one group (kept apart when it would be alone). */
export function suppressSmall(
  groups: readonly CostGroup[],
  minimum: number,
  otherLabel: string,
): CostGroup[] {
  if (minimum <= 1) return [...groups];
  const keep = groups.filter((g) => g.headcount >= minimum);
  const small = groups.filter((g) => g.headcount < minimum);
  if (small.length === 0) return keep;
  const merged: CostGroup = {
    key: OTHER_KEY,
    label: otherLabel,
    headcount: small.reduce((n, g) => n + g.headcount, 0),
    gross: sum(small.map((g) => g.gross)),
    employerContributions: sum(small.map((g) => g.employerContributions)),
    cost: sum(small.map((g) => g.cost)),
  };
  // Even merged, a group below the minimum would show too few people: it joins the largest kept group.
  if (merged.headcount < minimum && keep.length > 0) {
    const biggest = keep[0]!;
    biggest.headcount += merged.headcount;
    biggest.gross += merged.gross;
    biggest.employerContributions += merged.employerContributions;
    biggest.cost += merged.cost;
    return keep;
  }
  return [...keep, merged];
}

export interface CostChange {
  /** Paise change of cost to company (current less previous); null when there is no earlier figure. */
  change: bigint | null;
  /** Whole percent change, rounded half away from zero; null when there is no earlier figure or it was nil. */
  percent: number | null;
}

/** The change in cost to company against the previous period, by group key. */
export function changeFrom(
  current: readonly CostGroup[],
  previous: readonly CostGroup[] | null,
): Map<string, CostChange> {
  const before = new Map((previous ?? []).map((g) => [g.key, g]));
  const out = new Map<string, CostChange>();
  for (const g of current) {
    const was = before.get(g.key);
    if (!previous || !was) {
      out.set(g.key, { change: null, percent: null });
      continue;
    }
    const change = g.cost - was.cost;
    let percent: number | null = null;
    if (was.cost !== 0n) {
      // Tenths of a percent, rounded half away from zero, all in whole numbers.
      const twice = (change * 2000n) / was.cost;
      const tenths = (twice + (twice >= 0n ? 1n : -1n)) / 2n;
      percent = Number(tenths) / 10;
    }
    out.set(g.key, { change, percent });
  }
  return out;
}

export function costTotals(groups: readonly CostGroup[]) {
  return {
    headcount: groups.reduce((n, g) => n + g.headcount, 0),
    gross: sum(groups.map((g) => g.gross)),
    employerContributions: sum(groups.map((g) => g.employerContributions)),
    cost: sum(groups.map((g) => g.cost)),
  };
}
