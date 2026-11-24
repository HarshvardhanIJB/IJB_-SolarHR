import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored). */
export const HR_STATE = join(import.meta.dirname, '.auth', 'hr.json');
export const HR2_STATE = join(import.meta.dirname, '.auth', 'hr2.json');
export const MANAGER_STATE = join(import.meta.dirname, '.auth', 'manager.json');
export const EMPLOYEE_STATE = join(import.meta.dirname, '.auth', 'employee.json');
export const IDS_FILE = join(import.meta.dirname, '.auth', 'ids.json');

/** Where this package remembers what the attendance and leave clock files held before. */
export const ATTENDANCE_CLOCK_BACKUP = join(
  import.meta.dirname,
  '.auth',
  'attendance-clock.backup',
);
export const LEAVE_CLOCK_BACKUP = join(import.meta.dirname, '.auth', 'leave-clock.backup');

/**
 * The time every screen and the story are shot at: Friday 6 November 2026, 10:00 in India. The
 * server reads attendance's and leave's clocks from files (outside production), so the setup points
 * both here and the cleanup puts them back; nothing depends on the day the tests run.
 */
export const NOW = '2026-11-06T04:30:00.000Z';
export const TODAY = '2026-11-06';

/** Everything this package creates carries this prefix (legal entity code, seat codes) or this suffix (names). */
export const PREFIX = 'HMW';
export const SUFFIX = 'Demo-Home';

/** The invented people of the story. */
export const PEOPLE = {
  hr: `Kavya Rao ${SUFFIX}`,
  hr2: `Rohit Iyer ${SUFFIX}`,
  /** Reports to nobody with a login: his requests wait for HR. */
  lead: `Lata Shah ${SUFFIX}`,
  asha: `Asha Pillai ${SUFFIX}`,
  bala: `Bala Menon ${SUFFIX}`,
  chetan: `Chetan Iyer ${SUFFIX}`,
  /**
   * Nobody the stories use: a name whose letters p-a-y-r-o-l-l occur in this order ("Payal Rao Lalli"), which
   * cmdk's own fuzzy scorer matched to the query "payroll" and ranked among the pages. The palette tests
   * rely on it being in the list of people.
   */
  fuzzy: `Payal Rao Lalli ${SUFFIX}`,
} as const;

/** The days of the story. */
export const DAYS = {
  /** Asha's leave request (Monday and Tuesday). */
  leaveFrom: '2026-11-09',
  leaveTo: '2026-11-10',
  /** Bala is on approved leave today. */
  balaLeave: TODAY,
  /** Asha's correction. */
  correction: '2026-11-05',
  /** Chetan joins. */
  joins: '2026-11-16',
  /** Lata's two single-day leaves, decided together by HR. */
  lataLeave1: '2026-11-17',
  lataLeave2: '2026-11-18',
} as const;
