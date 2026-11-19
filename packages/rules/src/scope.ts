import type { Scope } from './model';

/**
 * Scope matching. A version applies to a query when every level the version names equals the
 * query's level. When several match, the most specific wins, by weight:
 * grade 8 > entity 4 > state 2 > country 1 (country is always present).
 * So the fallback order for a query naming all levels is:
 *   state+entity+grade, entity+grade, state+grade, grade, state+entity, entity, state, country.
 * Two matching versions can only tie when their scopes are identical, which overlap rejection
 * prevents for approved versions.
 */
export const SCOPE_LEVELS = ['country', 'state', 'entity', 'grade'] as const;
export type ScopeLevel = (typeof SCOPE_LEVELS)[number];

const WEIGHT: Record<ScopeLevel, number> = { country: 1, state: 2, entity: 4, grade: 8 };

export function scopeWeight(scope: Scope): number {
  return SCOPE_LEVELS.reduce(
    (sum, level) => (scope[level] !== undefined ? sum + WEIGHT[level] : sum),
    0,
  );
}

export function scopeMatches(versionScope: Scope, query: Scope): boolean {
  return SCOPE_LEVELS.every(
    (level) => versionScope[level] === undefined || versionScope[level] === query[level],
  );
}

/** True when some query could match both scopes. */
export function scopesCompatible(a: Scope, b: Scope): boolean {
  return SCOPE_LEVELS.every(
    (level) => a[level] === undefined || b[level] === undefined || a[level] === b[level],
  );
}

/** Canonical text key, e.g. `IN/MH/*\/M1`. */
export function scopeKey(scope: Scope): string {
  return SCOPE_LEVELS.map((level) => scope[level] ?? '*').join('/');
}

/** Every scope that could serve `query`, most specific first. */
export function fallbackChain(query: Scope): Scope[] {
  const optional = (['state', 'entity', 'grade'] as const).filter((l) => query[l] !== undefined);
  const chain: Scope[] = [];
  for (let mask = 0; mask < 1 << optional.length; mask++) {
    const scope: Scope = { country: query.country };
    optional.forEach((level, i) => {
      if (mask & (1 << i)) scope[level] = query[level];
    });
    chain.push(scope);
  }
  return chain.sort((a, b) => scopeWeight(b) - scopeWeight(a));
}
