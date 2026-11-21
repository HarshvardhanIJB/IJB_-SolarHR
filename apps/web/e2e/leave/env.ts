import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored). */
export const HR_STATE = join(import.meta.dirname, '.auth', 'hr.json');
export const HR2_STATE = join(import.meta.dirname, '.auth', 'hr2.json');
export const EMPLOYEE_STATE = join(import.meta.dirname, '.auth', 'employee.json');
export const MANAGER_STATE = join(import.meta.dirname, '.auth', 'manager.json');

/**
 * File holding the instant the web server treats as "now" for leave (the server reads it when
 * LEAVE_TEST_CLOCK_FILE names it, outside production only). It is this package's own: moving it never
 * moves another package's clock.
 */
export const LEAVE_CLOCK_FILE =
  process.env.SOLARHR_E2E_LEAVE_CLOCK ??
  join(tmpdir(), `solarhr-e2e-leave-clock-${process.env.E2E_PORT ?? 3100}.txt`);

/** Where this package remembers what the attendance clock file held before, so it can put it back. */
export const ATTENDANCE_CLOCK_BACKUP = join(
  import.meta.dirname,
  '.auth',
  'attendance-clock.backup',
);

/** The time every screen and the story are shot at: Thursday 14 March 2030, 11:30 in India. */
export const NOW = '2030-03-14T06:00:00.000Z';
export const TODAY = '2030-03-14';

/** The days of the story (all in 2030, so they never depend on the day the tests run). */
export const DAYS = {
  /** Monday: the leave starts. */
  from: '2030-03-11',
  /** The holiday inside the leave (Wednesday). */
  holiday: '2030-03-13',
  /** Thursday: leave in the first half only. */
  to: '2030-03-14',
  /** A holiday that is worked, earning a compensatory day off. */
  workedHoliday: '2030-03-06',
  /** The day of unpaid leave. */
  unpaid: '2030-03-08',
} as const;

/** Invented people of this package (all prefixed so no other package's data can match them). */
export const PEOPLE = {
  hr: 'Asha Demo-LeaveHR',
  hr2: 'Zubin Demo-LeaveHR',
  manager: 'Mira Demo-LeaveMgr',
  employee: 'Esha Demo-LeaveEmp',
  other: 'Farid Demo-LeaveEmp',
} as const;

/** Seats of this package (a prefix of its own). */
export const SEATS = { manager: 'LVE-0001', employee: 'LVE-0002', other: 'LVE-0003' } as const;

export const CALENDAR_NAME = 'E2E leave holidays 2030';
export const HOLIDAY_NAME = 'Demo Spring Festival';
export const WORKED_HOLIDAY_NAME = 'Demo Founders Day';

/** The text of a balance tile: the animated number is written twice (visible and for screen readers). */
export const daysText = (days: string) => `${days}${days}`;
