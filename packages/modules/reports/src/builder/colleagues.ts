import type { ScopedSession } from '@solarhr/core';

/*
 * Whom a person may be offered when sharing: only colleagues they may already see. Who that is
 * belongs to the people module, which registers its rule here (this package imports no module).
 * With no rule registered nobody is offered; roles still are.
 */

/** The logins of the people the session's actor may see. */
export type ColleagueRule = (s: ScopedSession) => Promise<ReadonlySet<string>>;

let rule: ColleagueRule | undefined;

export function registerColleagueRule(found: ColleagueRule): void {
  rule = found;
}

export const visibleColleagues = async (s: ScopedSession): Promise<ReadonlySet<string>> =>
  rule ? rule(s) : new Set();
