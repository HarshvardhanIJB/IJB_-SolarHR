import { absenceChapter } from './absence';
import { accessChapter } from './access';
import { benefitsChapter } from './benefits';
import { billPhotosChapter } from './bill-photos';
import { bonusChapter } from './bonus';
import { devicesChapter } from './devices';
import { engagementChapter } from './engagement';
import { exitsChapter, exitsLateChapter } from './exits';
import { expensesChapter } from './expenses';
import { helpdeskChapter } from './helpdesk';
import { hiringChapter } from './hiring';
import { incentivesChapter, incentivesLateChapter } from './incentives';
import { joinersChapter } from './joiners';
import { joiningKitChapter } from './joining-kit';
import { openingChapter, openingFiguresChapter } from './opening';
import { learningChapter } from './learning';
import { ledgersChapter } from './ledgers';
import { leaveRulesChapter } from './leave-rules';
import { musterChapter } from './muster';
import { payChapter } from './pay';
import { payDocumentsChapter } from './pay-documents';
import { peopleChapter } from './people';
import { pettyCashChapter } from './petty-cash';
import { profilesChapter } from './profiles';
import { recordsChapter } from './records';
import { reportsChapter } from './reports';
import type { Chapter } from './shared';
import { statutoryChapter } from './statutory';
import { taxChapter } from './tax';
import { timeChapter } from './time';
import { timesheetsChapter } from './timesheets';
import { vaultChapter } from './vault';

export type { Chapter } from './shared';

/*
 * The chapters in the order they run. A chapter names the chapters it needs; when one of those did
 * not finish in this run, it is reported as not run and the others go on.
 *
 * Exits run before time and pay (a leaver's days stop at the last working day, and the pay chapter
 * settles the leaving month); the stock check's late recovery needs the settlement paid, so it runs
 * after pay.
 *
 * Adding a chapter: the package that adds it declares its own `statementBudget` beside its key. Push
 * once without one; the test job's notice "Demo story statements" names the chapter with its count and
 * "no budget yet". Set the budget to that count plus about ten percent. A package that makes another
 * chapter send more raises that chapter's budget in the same commit and says why. A count far above
 * what the chapter shows is usually one query per person or per day: batch it before raising anything.
 */
export const CHAPTERS: Chapter[] = [
  peopleChapter,
  exitsChapter,
  // Before time and pay: the joiners' days are punched and their months paid like everyone's.
  joinersChapter,
  // Before anything computes pay: the story starts part-way through a tax year.
  openingChapter,
  // Before pay, so the runs take the share of the insurance it enrols people in.
  benefitsChapter,
  timeChapter,
  // After time: the gate device's log fills the days time left to it.
  devicesChapter,
  // After time: hours are logged beside attendance, leave and holidays.
  timesheetsChapter,
  expensesChapter,
  // After expenses: bills read from their photos (by a stand-in), one of them claimed before.
  billPhotosChapter,
  // Before pay: the month's register is written in the company's own layout.
  payDocumentsChapter,
  // Before pay: the cycle that a locked run of an older month takes is approved first.
  incentivesChapter,
  // Before pay: the runs use what people declared.
  taxChapter,
  payChapter,
  // After pay: ledgers for the locked runs' journals, and one file taken.
  ledgersChapter,
  // After pay: the earlier cycle is paid by now, so the next ones can be opened.
  incentivesLateChapter,
  exitsLateChapter,
  // After pay, so that the person who stopped coming is on the current draft run like anyone.
  absenceChapter,
  statutoryChapter,
  // After time: the company's day codes and this cycle's muster.
  musterChapter,
  bonusChapter,
  // After pay and bonus: these figures change no run already made.
  openingFiguresChapter,
  recordsChapter,
  // After records: the handovers the records chapter makes come first; this fills what stays empty.
  profilesChapter,
  hiringChapter,
  // Cash at two site offices, held by demo logins the people chapter has made.
  pettyCashChapter,
  // Independent of the others: help requests and a grievance, asked and answered by the demo logins.
  helpdeskChapter,
  // Needs only the people: thank-you notes, surveys and announcements.
  engagementChapter,
  // Training, certificates and skills of the invented people (needs only the people chapter).
  learningChapter,
  // Independent: the one list of the reports screens that no other chapter gives a row.
  reportsChapter,
  // After the story's own leave and pay: the company's leave rules, invented.
  leaveRulesChapter,
  // After the joiners: the company's own joining forms (they signed the product's before these).
  joiningKitChapter,
  // Needs only the people: a checklist, one legal hold and one approved export.
  vaultChapter,
  // Last: the one access change of the story (the payroll login signed out everywhere).
  accessChapter,
];
