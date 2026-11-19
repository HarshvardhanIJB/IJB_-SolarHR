/** Scope of a read: the state (empty = India-wide) and the date. */
export interface ReadScope {
  asOf: string;
  state: string;
}

export function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const STATE_CODES = [
  'AP',
  'AR',
  'AS',
  'BR',
  'CG',
  'DL',
  'GA',
  'GJ',
  'HR',
  'HP',
  'JH',
  'JK',
  'KA',
  'KL',
  'MP',
  'MH',
  'MN',
  'ML',
  'MZ',
  'NL',
  'OD',
  'PB',
  'RJ',
  'SK',
  'TN',
  'TS',
  'TR',
  'UP',
  'UK',
  'WB',
] as const;

/** Query string of the scope controls, kept in the address so a view can be shared. */
export function scopeQuery(
  scope: ReadScope,
  extra: Record<string, string | undefined> = {},
): string {
  const params = new URLSearchParams();
  params.set('asOf', scope.asOf);
  if (scope.state) params.set('state', scope.state);
  for (const [k, v] of Object.entries(extra)) if (v) params.set(k, v);
  return `?${params.toString()}`;
}

