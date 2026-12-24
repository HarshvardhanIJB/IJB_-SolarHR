import { applicability, type Applicability, type Facts } from '../applicability';
import type { Party, Rule } from './model';

/*
 * Which forms apply to a joiner and where each one stands. Pure.
 */

export interface RuleContext {
  facts: Facts;
  /** Raw answers, for rules on the company's own ticks. */
  values: Record<string, string | null>;
  /** For each limit a rule names: whether the offered pay is at or under it. */
  payAtMost: Record<string, boolean | undefined>;
}

/** All rules must hold; one on something nobody has said yet leaves the answer open. */
export function ruleApplicability(rules: readonly Rule[] | undefined, ctx: RuleContext) {
  let unknown = false;
  for (const rule of rules ?? []) {
    let result: Applicability;
    if (rule.fact === 'answer') {
      const value = ctx.values[rule.answer];
      result =
        value === null || value === undefined
          ? 'unknown'
          : rule.value.includes(value) === (rule.op === 'in')
            ? 'applies'
            : 'not';
    } else if (rule.fact === 'payAtMost') {
      const under = ctx.payAtMost[rule.value];
      result = under === undefined ? 'unknown' : under ? 'applies' : 'not';
    } else {
      result = applicability([rule], ctx.facts);
    }
    if (result === 'not') return 'not';
    if (result === 'unknown') unknown = true;
  }
  return unknown ? 'unknown' : 'applies';
}

export type KitFormStatus =
  /** The rules leave this joiner out. */
  | 'not_applicable'
  /** It depends on something not said yet. */
  | 'maybe'
  /** The joiner still has something to give. */
  | 'to_fill'
  /** Ready for the joiner to sign. */
  | 'to_sign'
  /** The joiner is done; HR or another signer is not. */
  | 'waiting'
  /** Everything asked and signed. */
  | 'complete'
  /** HR has checked it. */
  | 'verified';

export function formStatusOf(input: {
  applies: Applicability;
  missing: readonly { by: Party | 'company' }[];
  slots: readonly { party: Party; signed: boolean }[];
  verified: boolean;
}): KitFormStatus {
  if (input.applies === 'not') return 'not_applicable';
  if (input.verified) return 'verified';
  if (input.applies === 'unknown') return 'maybe';
  if (input.missing.some((m) => m.by === 'joiner')) return 'to_fill';
  if (input.slots.some((s) => s.party === 'joiner' && !s.signed)) return 'to_sign';
  if (input.missing.length > 0 || input.slots.some((s) => !s.signed)) return 'waiting';
  return 'complete';
}
