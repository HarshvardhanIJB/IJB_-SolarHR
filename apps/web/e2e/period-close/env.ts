import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored). */
export const HR_STATE = join(import.meta.dirname, '.auth', 'hr.json');
export const HR2_STATE = join(import.meta.dirname, '.auth', 'hr2.json');
export const DIRECTOR_STATE = join(import.meta.dirname, '.auth', 'director.json');
export const HEAD_STATE = join(import.meta.dirname, '.auth', 'head.json');
export const LEAD_STATE = join(import.meta.dirname, '.auth', 'lead.json');
export const EMPLOYEE_STATE = join(import.meta.dirname, '.auth', 'employee.json');
export const IDS_FILE = join(import.meta.dirname, '.auth', 'ids.json');

/**
 * File holding the instant the web server treats as "now" for period close (the server reads it when
 * CLOSE_TEST_CLOCK_FILE names it, outside production only). This package's own: moving it never moves
 * another package's clock. Attendance and leave read the same instant from their own files, which the
 * setup points here and the cleanup puts back.
 */
export const CLOSE_CLOCK_FILE =
  process.env.SOLARHR_E2E_CLOSE_CLOCK ??
  join(tmpdir(), `solarhr-e2e-close-clock-${process.env.E2E_PORT ?? 3100}.txt`);

/** Where this package remembers what the attendance and leave clock files held before. */
export const ATTENDANCE_CLOCK_BACKUP = join(
  import.meta.dirname,
  '.auth',
  'attendance-clock.backup',
);
export const LEAVE_CLOCK_BACKUP = join(import.meta.dirname, '.auth', 'leave-clock.backup');
/**
 * What the close clock file held before this package pinned it ({ existed, content }), so the cleanup
 * can put it back exactly, or remove the file when there was none. Kept apart from the two above: those
 * hold '' for "no file" and are not put back in that case.
 */
export const CLOSE_CLOCK_BACKUP = join(import.meta.dirname, '.auth', 'close-clock.backup');

/** The time every screen and the story are shot at: Monday 28 July 2031, 10:00 in India. */
export const NOW = '2031-07-28T04:30:00.000Z';
export const TODAY = '2031-07-28';

/**
 * The period of the story: 26 June to 25 July 2031 (cycle 26th to 25th, invented demo values), ended
 * three days ago, confirmations due 30 July. All days are in 2031 so nothing depends on the day the
 * tests run, and no calendar of any other package has holidays there.
 */
export const PERIOD = { from: '2031-06-26', to: '2031-07-25', cutOff: '2031-07-30' } as const;
export const PREVIOUS = { from: '2031-05-26', to: '2031-06-25' } as const;

/** Days of the story. */
export const DAYS = {
  /** Asha has no punches: an absence nothing explains until she regularises it. */
  absent: '2031-07-15',
  /** Dev has no punches either; HR turns it into loss of pay. */
  devAbsent: '2031-07-16',
  /** Asha works an hour and a quarter over. */
  overtime: '2031-07-08',
  /** A day in the closed period the correction and leave request are refused for. */
  locked: '2031-07-10',
  /** The last working days of the period (leave request refused here). */
  leaveLocked: '2031-07-24',
  /** Chetan joins inside the period. */
  joined: '2031-07-12',
  /** The day found to be loss of pay after the close. */
  late: '2031-07-09',
} as const;

/** The prefix of this package's own legal entity, seats and logins. */
export const PREFIX = 'WPE';

/** Invented people of this package (all end in "Demo-Close"). */
export const PEOPLE = {
  hr: 'Asha Demo-CloseHR',
  hr2: 'Zubin Demo-CloseHR',
  director: 'Meera Rao Demo-Close',
  head: 'Hari Kumar Demo-Close',
  lead: 'Lata Shah Demo-Close',
  asha: 'Asha Pillai Demo-Close',
  bala: 'Bala Menon Demo-Close',
  chetan: 'Chetan Iyer Demo-Close',
  dev: 'Dev Anand Demo-Close',
} as const;

/** A second legal entity with a reporting line this many managers deep (the line screen must survive depth on a phone). */
export const CHAIN_PREFIX = 'WPD';
export const CHAIN_LEVELS = 6;
