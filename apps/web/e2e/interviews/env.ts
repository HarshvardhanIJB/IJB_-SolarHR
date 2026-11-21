import { join } from 'node:path';

const auth = (name: string) => join(import.meta.dirname, '..', 'org', '.auth', name);

/** Saved sessions the interview screen checks share (written by setup.spec.ts; the folder is git-ignored). */
export const INTERVIEWS_HR_STATE = auth('interviews-hr.json');
export const INTERVIEWS_PANEL_STATE = auth('interviews-panel.json');
export const INTERVIEWS_CANDIDATE_STATE = auth('interviews-candidate.json');

/** The demo opening of the hiring seed. */
export { DEMO_SLUG } from '../pipeline/env';

/**
 * The demo interviews are on fixed days far enough ahead to always be in the future. The calendar
 * screens open on `DAYS.today` through the page's `?date=` link, so they read the same on every run
 * whatever the real date (and hour) is: no screen takes its date from a browser clock.
 */
export const DAYS = {
  today: '2030-03-05',
  esha: '2030-03-08',
  meera: '2030-03-12',
  chitra: '2030-03-13',
} as const;

/** Invented people of this package. */
export const PEOPLE = {
  hr: 'Hana Demo-Interviews',
  panel1: 'Ishaan Demo-Panelist',
  panel2: 'Kabir Demo-Panelist',
  approver: 'Anil Demo-Approver',
  candidate: 'Meera Demo-Applicant',
} as const;
export const CANDIDATE_PHONE = '9000020001';

/** This package's own opening (never used by the hiring and pipeline tests) and its two applicants. */
export const INTERVIEWS_SLUG = 'interviews-demo-opening';
export const FLAGGED = { name: 'Dhruv Demo-Flagged', phone: '9000030001' } as const;
export const CLEAR = { name: 'Ria Demo-Clear', phone: '9000030002' } as const;
