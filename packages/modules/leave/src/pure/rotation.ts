import { addDays } from './dates';

/*
 * Site rotation leave: every so many consecutive days at a site away from base earn a block of paid
 * days. One day away from the site breaks the cycle. Days off at the site count; a block earned does
 * not add to the block before it.
 */

export interface RotationCycle {
  /** 1 for the first block of a posting. */
  number: number;
  from: string;
  to: string;
}

/** The completed cycles among the days at site, up to `upTo`. `atSite` answers for one date. */
export function rotationCycles(input: {
  from: string;
  upTo: string;
  cycleDays: number;
  atSite: (date: string) => boolean;
}): RotationCycle[] {
  const out: RotationCycle[] = [];
  let start: string | null = null;
  let run = 0;
  let number = 0;
  for (let date = input.from; date <= input.upTo; date = addDays(date, 1)) {
    if (!input.atSite(date)) {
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
