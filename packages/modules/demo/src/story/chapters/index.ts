import { accessChapter } from './access';
import { bonusChapter } from './bonus';
import { exitsChapter, exitsLateChapter } from './exits';
import { expensesChapter } from './expenses';
import { helpdeskChapter } from './helpdesk';
import { hiringChapter } from './hiring';
import { incentivesChapter, incentivesLateChapter } from './incentives';
import { joinersChapter } from './joiners';
import { openingChapter, openingFiguresChapter } from './opening';
import { payChapter } from './pay';
import { peopleChapter } from './people';
import { profilesChapter } from './profiles';
import { recordsChapter } from './records';
import type { Chapter } from './shared';
import { statutoryChapter } from './statutory';
import { taxChapter } from './tax';
import { timeChapter } from './time';

export type { Chapter } from './shared';

/*
 * The chapters in the order they run. A chapter names the chapters it needs; when one of those did
 * not finish in this run, it is reported as not run and the others go on.
 *
 * Exits run before time and pay (a leaver's days stop at the last working day, and the pay chapter
 * settles the leaving month); the stock check's late recovery needs the settlement paid, so it runs
 * after pay.
 */
export const CHAPTERS: Chapter[] = [
  peopleChapter,
  exitsChapter,
  // Before time and pay: the joiners' days are punched and their months paid like everyone's.
  joinersChapter,
  // Before anything computes pay: the story starts part-way through a tax year.
  openingChapter,
  timeChapter,
  expensesChapter,
  // Before pay: the cycle that a locked run of an older month takes is approved first.
  incentivesChapter,
  // Before pay: the runs use what people declared.
  taxChapter,
  payChapter,
  // After pay: the earlier cycle is paid by now, so the next ones can be opened.
  incentivesLateChapter,
  exitsLateChapter,
  statutoryChapter,
  bonusChapter,
  // After pay and bonus: these figures change no run already made.
  openingFiguresChapter,
  recordsChapter,
  // After records: the handovers the records chapter makes come first; this fills what stays empty.
  profilesChapter,
  hiringChapter,
  // Independent of the others: help requests and a grievance, asked and answered by the demo logins.
  helpdeskChapter,
  // Last: the one access change of the story (the payroll login signed out everywhere).
  accessChapter,
];
