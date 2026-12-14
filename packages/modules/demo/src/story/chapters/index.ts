import { bonusChapter } from './bonus';
import { expensesChapter } from './expenses';
import { hiringChapter } from './hiring';
import { joinersChapter } from './joiners';
import { leaverChapter } from './leaver';
import { payChapter } from './pay';
import { peopleChapter } from './people';
import { recordsChapter } from './records';
import type { Chapter } from './shared';
import { statutoryChapter } from './statutory';
import { timeChapter } from './time';

export type { Chapter } from './shared';

/*
 * The chapters in the order they run. A chapter names the chapters it needs; when one of those did
 * not finish in this run, it is reported as not run and the others go on.
 *
 * Exit cases (offboarding) are not on main yet: a chapter `exits` belongs after `settlements` once
 * the offboarding module lands (an exit case opened, its clearances and a relieving letter).
 */
export const CHAPTERS: Chapter[] = [
  peopleChapter,
  leaverChapter,
  // Before time and pay: the joiners' days are punched and their months paid like everyone's.
  joinersChapter,
  timeChapter,
  expensesChapter,
  payChapter,
  statutoryChapter,
  bonusChapter,
  recordsChapter,
  hiringChapter,
];
