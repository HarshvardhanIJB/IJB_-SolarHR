/**
 * The monthly minimum wage that applies to a person for the bonus calculation ceiling ("₹7,000 or
 * the minimum wage, whichever is higher", review of WP-37): the `minimum_wage.monthly_rate` lookup
 * of the person's zone and skill, in the state the month was paid in. When the person's minimum
 * wage is marked not applicable (no zone), it is nil by design. When it should apply but no order
 * resolves, the answer says so (`missing`), so the caller raises an issue instead of a silent zero.
 */
import type { BusinessDate, RuleBook } from '@solarhr/rules';
import { evaluateLookup } from '@solarhr/rules';
import { errorText } from './common';

export type MinimumWage =
  | { readonly kind: 'applies'; readonly amount: bigint; readonly versionIds: readonly string[] }
  | { readonly kind: 'not_applicable' }
  | { readonly kind: 'missing'; readonly reason: string };

export function minimumWageMonthly(
  book: RuleBook,
  input: {
    readonly date: BusinessDate;
    /** The country of the rule scope (the caller's, never assumed here). */
    readonly country: string;
    readonly state: string | null;
    readonly zone: string | null;
    readonly skill: string | null;
  },
): MinimumWage {
  if (!input.zone || !input.skill) return { kind: 'not_applicable' };
  if (!input.state) return { kind: 'missing', reason: 'no state' };
  try {
    const r = book.resolve('minimum_wage', {
      date: input.date,
      scope: { country: input.country, state: input.state },
    });
    const value = evaluateLookup(r.lookup('monthly_rate'), [input.zone, input.skill]);
    if (value.t !== 'money') return { kind: 'missing', reason: 'not money' };
    return { kind: 'applies', amount: value.v, versionIds: [...r.versionIds] };
  } catch (error) {
    return { kind: 'missing', reason: errorText(error) };
  }
}
