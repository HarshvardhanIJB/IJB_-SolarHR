import type { ReadScope } from './hooks';
import { STATE_CODES, todayISO } from './hooks';

type Params = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The scope controls from a page's search params (a bad value falls back to today and India-wide). */
export function parseScope(params: Params): ReadScope {
  const asOf = first(params.asOf);
  const state = first(params.state);
  return {
    asOf: asOf && /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? asOf : todayISO(),
    state: state && (STATE_CODES as readonly string[]).includes(state) ? state : '',
  };
}

export { first as firstParam };
