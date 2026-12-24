import type { ScopedSession } from '@solarhr/core';
import type { OpeningCover, OpeningMonth } from './pure';

/*
 * The seam to opening pay and tax figures: one source of "what this person was paid before this
 * product paid them", registered by the opening-pay module when it is imported. This package knows
 * nothing of where the figures come from. With none registered nothing changes: no figure is added
 * and nobody is blocked. Every process that computes pay must import the module (web, worker).
 */

export interface ApprovedCover extends OpeningCover {
  /** The approved version's id: changes whenever what a run would read changes. */
  id: string;
}

export interface OpeningPaySource {
  /**
   * The latest approved version per legal entity of each person, without amounts. A person absent
   * from the answer may not be read by the signed-in user: that is not "nothing recorded".
   */
  coverage(
    s: ScopedSession,
    query: { personIds: readonly string[]; taxYear: { start: string; label: string } },
  ): Promise<ReadonlyMap<string, readonly ApprovedCover[]>>;
  /**
   * The month rows of approved figures by version id. A version absent from the answer may not be
   * read by the signed-in user.
   */
  months(
    s: ScopedSession,
    query: { versionIds: readonly string[] },
  ): Promise<ReadonlyMap<string, readonly OpeningMonth[]>>;
  /**
   * The approved month rows that fall in a range of months (the statutory bonus counts the wages of
   * a whole accounting year), for chosen people or everyone a legal entity employed. Refuses where
   * the signed-in user works money out of past wages, sees that figures exist and may not read them;
   * anyone else goes without them.
   */
  monthsBetween(
    s: ScopedSession,
    query: { from: string; to: string; legalEntityId?: string; personIds?: readonly string[] },
  ): Promise<readonly { personId: string; month: OpeningMonth }[]>;
  /** Of these people, those with approved figures for the tax year that starts on a date. */
  broughtIn(
    s: ScopedSession,
    query: { personIds: readonly string[]; taxYearStart: string },
  ): Promise<ReadonlySet<string>>;
}

let registered: OpeningPaySource | null = null;

export function registerOpeningPaySource(source: OpeningPaySource): void {
  registered = source;
}

export function openingPaySource(): OpeningPaySource | null {
  return registered;
}

/** Of these people, those paid outside this product earlier in the year (a payslip says so). */
export async function openingBroughtIn(
  s: ScopedSession,
  query: { personIds: readonly string[]; taxYearStart: string },
): Promise<ReadonlySet<string>> {
  return (await registered?.broughtIn(s, query)) ?? new Set<string>();
}

export function resetOpeningPaySource(): void {
  registered = null;
}
