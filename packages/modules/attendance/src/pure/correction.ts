/*
 * The last day a correction of a day may be asked for: so many calendar or working days after it,
 * and, if the policy says so, never after the cut-off of the attendance period it lies in. Pure.
 */
import { addDays } from '../engine/time';

export const WINDOW_UNITS = ['calendar', 'working'] as const;
export type WindowUnit = (typeof WINDOW_UNITS)[number];

export interface CorrectionRule {
  days: number;
  unit: WindowUnit;
  untilCutOff: boolean;
}

/** How far ahead working days are looked for: longer than any run of days off. */
export const WORKING_LOOKAHEAD = 120;

export function lastCorrectionDay(input: {
  workDate: string;
  rule: CorrectionRule;
  /** Whether the person works on a date (not a weekly off or holiday). Used for working days. */
  isWorkingDay: (date: string) => boolean;
  /** The cut-off date of the period holding the day; null when there is none. */
  cutOffDate: string | null;
}): string {
  const { workDate, rule } = input;
  let last = workDate;
  if (rule.unit === 'calendar') last = addDays(workDate, Math.max(0, rule.days));
  else {
    let left = rule.days;
    for (let i = 1; left > 0 && i <= WORKING_LOOKAHEAD; i += 1) {
      const date = addDays(workDate, i);
      last = date;
      if (input.isWorkingDay(date)) left -= 1;
    }
  }
  if (rule.untilCutOff && input.cutOffDate !== null && input.cutOffDate < last)
    return input.cutOffDate;
  return last;
}
