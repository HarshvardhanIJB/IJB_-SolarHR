import { daysBetween } from './dates';
import type { TypeRules } from './type-rules';

/* Conditions on who may take a type, and on each occasion of it. */

export interface OccasionInput {
  rules: TypeRules;
  confirmed: boolean;
  fromDate: string;
  eventDate: string | null;
  relation: string | null;
  /** Days this request counts, in thousandths. */
  milliDays: number;
  /** Earlier requests of this type that are waiting or approved. */
  prior: readonly { eventDate: string | null; milliDays: number }[];
}

export type OccasionProblem = {
  code:
    | 'notConfirmed'
    | 'eventDateMissing'
    | 'beforeEvent'
    | 'tooLongAfterEvent'
    | 'relationMissing'
    | 'occasionsUsed'
    | 'overOccasion';
  params?: Record<string, number | string>;
};

export function occasionProblems(input: OccasionInput): OccasionProblem[] {
  const { rules } = input;
  const out: OccasionProblem[] = [];
  if (rules.confirmedOnly && !input.confirmed) out.push({ code: 'notConfirmed' });

  const needsDate = rules.eventWithinDays !== undefined || rules.daysPerOccasion !== undefined;
  if (needsDate && !input.eventDate) out.push({ code: 'eventDateMissing' });
  if (rules.eventWithinDays !== undefined && input.eventDate) {
    const after = daysBetween(input.eventDate, input.fromDate);
    if (after < 0) out.push({ code: 'beforeEvent' });
    else if (after > rules.eventWithinDays) {
      out.push({ code: 'tooLongAfterEvent', params: { days: rules.eventWithinDays } });
    }
  }
  if (rules.relations && rules.relations.length > 0) {
    if (!input.relation || !rules.relations.includes(input.relation)) {
      out.push({ code: 'relationMissing', params: { relations: rules.relations.join(', ') } });
    }
  }

  // An occasion is an event: requests naming the same event date share it.
  const sameEvent = input.eventDate
    ? input.prior.filter((p) => p.eventDate === input.eventDate)
    : [];
  if (rules.maxOccasions !== undefined && sameEvent.length === 0) {
    const events = new Set(input.prior.map((p, i) => p.eventDate ?? `#${i}`));
    if (events.size >= rules.maxOccasions) {
      out.push({ code: 'occasionsUsed', params: { times: rules.maxOccasions } });
    }
  }
  if (rules.daysPerOccasion !== undefined) {
    const used = sameEvent.reduce((sum, p) => sum + p.milliDays, 0);
    if (used + input.milliDays > rules.daysPerOccasion * 1000) {
      out.push({
        code: 'overOccasion',
        params: {
          days: rules.daysPerOccasion,
          leftMilli: Math.max(0, rules.daysPerOccasion * 1000 - used),
        },
      });
    }
  }
  return out;
}
