import { ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import { dueDate, type RuleBook } from '@solarhr/rules';
import type { DueLookup } from './pure';

/*
 * Reading the rule packs. Due dates and ceilings come from the versions in force on the date asked
 * for; no date or amount is written in this module. The rules are not personal data, so the module
 * reads the book as the system, after its own permission checks.
 */

const COUNTRY = 'IN';

export function ruleBook(s: ScopedSession): Promise<RuleBook> {
  const system = new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());
  return loadRuleBook(system);
}

export interface Gap {
  pack: string;
  entry: string;
  stateCode: string | null;
}

/** A due-date lookup over a book. Missing rules are collected in `gaps` (shown to the user, never silently dropped). */
export function dueLookup(book: RuleBook, gaps: Gap[] = []): DueLookup {
  return ({ pack, entry, periodFrom, stateCode }) => {
    try {
      const resolution = book.resolve(pack, {
        date: periodFrom,
        scope: stateCode ? { country: COUNTRY, state: stateCode } : { country: COUNTRY },
      });
      const date = dueDate(resolution.calendar('due'), entry, periodFrom);
      return date ? { date, versionId: resolution.versionId } : null;
    } catch {
      if (!gaps.some((g) => g.pack === pack && g.entry === entry && g.stateCode === stateCode))
        gaps.push({ pack, entry, stateCode });
      return null;
    }
  };
}

/** The EDLI wage ceiling in force on a date (paise), or null when no rule is. */
export function edliCeiling(book: RuleBook, date: string): bigint | null {
  try {
    return book.resolve('pf', { date, scope: { country: COUNTRY } }).money('edli_wage_ceiling');
  } catch {
    return null;
  }
}
