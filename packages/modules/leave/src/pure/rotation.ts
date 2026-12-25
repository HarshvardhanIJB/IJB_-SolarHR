import { addDays } from './dates';

/*
 * Site rotation leave: every so many consecutive days of a posting away from base earn a block of
 * paid days. What counts as a day is the company's choice: every calendar day of the posting, or
 * days attended at the site. A block earned does not add to the block before it.
 */

export interface RotationCycle {
  /** 1 for the first block of a posting. */
  number: number;
  from: string;
  to: string;
}

/** A day counts, is passed over (a day off when attendance is counted), or ends the run. */
export type RotationDay = 'counts' | 'neutral' | 'breaks';

export function rotationCycles(input: {
  from: string;
  upTo: string;
  cycleDays: number;
  dayAt: (date: string) => RotationDay;
  /**
   * Stretches that already earned a block. A day earns once, so they are passed over, however the
   * cycle length or the attendance record has changed since.
   */
  spent?: readonly { from: string; to: string }[];
}): RotationCycle[] {
  const out: RotationCycle[] = [];
  let start: string | null = null;
  let run = 0;
  let number = 0;
  for (let date = input.from; date <= input.upTo; date = addDays(date, 1)) {
    const day = input.spent?.some((x) => date >= x.from && date <= x.to)
      ? 'neutral'
      : input.dayAt(date);
    if (day === 'neutral') continue;
    if (day === 'breaks') {
      start = null;
      run = 0;
      number = 0;
      continue;
    }
    start ??= date;
    run += 1;
    if (run === input.cycleDays) {
      number += 1;
      out.push({ number, from: start, to: date });
      start = null;
      run = 0;
    }
  }
  return out;
}
