import { tmpdir } from 'node:os';
import { join } from 'node:path';

/*
 * Saved sessions of the goals, reviews and feedback tests (written by setup.spec.ts). They sit in the
 * organisation tests' own `.auth` folder, which is git-ignored.
 */
const auth = (name: string) => join(import.meta.dirname, '..', 'org', '.auth', name);

export const PERF_ASHA_STATE = auth('perf-asha.json');
export const PERF_BALA_STATE = auth('perf-bala.json');
export const PERF_LEAD_STATE = auth('perf-lead.json');
export const PERF_HR_STATE = auth('perf-hr.json');
export const PERF_EXEC_STATE = auth('perf-exec.json');
export const PERF_IDS_FILE = auth('perf-ids.json');

/** Where the folder of recorded clock files sits (the same git-ignored folder). */
export const PERF_CLOCKS_DIR = join(import.meta.dirname, '..', 'org', '.auth');

/**
 * The file holding the instant the web server treats as "now" for goals and reviews (the server
 * reads it when PERFORMANCE_TEST_CLOCK_FILE names it, outside production only). This package's own
 * file: moving it never moves another package's clock.
 */
export const PERFORMANCE_CLOCK_FILE =
  process.env.SOLARHR_E2E_PERFORMANCE_CLOCK ??
  join(tmpdir(), `solarhr-e2e-performance-clock-${process.env.E2E_PORT ?? 3100}.txt`);

/**
 * The time every screen and the story are shot at: Monday 3 May 2027, 10:00 in India. The annual
 * cycle below is then in the calibration stage of its dates and in calibration by status; the
 * half-year cycle is open.
 */
export const NOW = '2027-05-03T04:30:00.000Z';
export const TODAY = '2027-05-03';

/** The prefix of this package's own legal entity and seats; every invented name ends in the suffix. */
export const PREFIX = 'WPP';
export const SUFFIX = 'Demo-Perf';

/** The people of the reporting line (the same keys as the test team of the period-close package). */
export const TEAM_KEYS = ['director', 'head', 'lead', 'asha', 'bala', 'chetan', 'dev'] as const;
export type TeamKey = (typeof TEAM_KEYS)[number];

/** The invented people of the story (the first seven are the team; the last two are HR). */
export const PEOPLE = {
  director: `Meera Rao ${SUFFIX}`,
  head: `Hari Kumar ${SUFFIX}`,
  lead: `Lata Shah ${SUFFIX}`,
  asha: `Asha Pillai ${SUFFIX}`,
  bala: `Bala Menon ${SUFFIX}`,
  chetan: `Chetan Iyer ${SUFFIX}`,
  dev: `Dev Anand ${SUFFIX}`,
  hr: `Hana Hrdesk ${SUFFIX}`,
  hrExec: `Hugo Hrexec ${SUFFIX}`,
} as const;

/** The two cycles: the annual one is in calibration, the half-year one is open. */
export const CYCLE_NAMES = {
  annual: `Annual review 2026-27 ${SUFFIX}`,
  half: `Half-year check-in 2026-27 ${SUFFIX}`,
} as const;

/** The dates of the annual cycle (the half-year cycle's stages all lie after the story's day). */
export const ANNUAL_DATES = {
  periodStart: '2026-04-01',
  periodEnd: '2027-03-31',
  cutoffDate: '2026-09-30',
  goalLockDate: '2027-01-31',
  selfDueOn: '2027-04-10',
  peerDueOn: '2027-04-17',
  managerDueOn: '2027-04-24',
  calibrationDueOn: '2027-05-07',
  plannedReleaseOn: '2027-05-14',
} as const;

/** Goal titles (they end in the suffix so a clean-up finds them even without their owner). */
export const GOAL_TITLES = {
  company: `Commission 100 sites on time ${SUFFIX}`,
  department: `Deliver the operations plan ${SUFFIX}`,
  ashaA: `Finish 12 rooftop commissionings ${SUFFIX}`,
  ashaB: `Train two new technicians ${SUFFIX}`,
  balaA: `Certify two junior technicians ${SUFFIX}`,
  /** The goal Asha adds on screen in the flow. */
  ashaNew: `Cut commissioning rework to 5 percent ${SUFFIX}`,
} as const;

/** What people wrote (the screens read these words back). */
export const STORY = {
  selfAchievements: {
    head: 'Kept three sites on schedule through the monsoon.',
    lead: 'Led the crew through twelve commissionings.',
    asha: 'Finished six commissionings and trained one technician.',
    bala: 'Handled the grid connection papers for four sites.',
    chetan: 'Learned the inverter commissioning steps in my first year.',
    dev: 'Covered the night shift at the storage site.',
  },
  selfGrowth: 'Lead a site next year.',
  managerSummary: {
    head: 'A steady year across the three sites.',
    lead: 'Held the crew together through a hard monsoon.',
    asha: 'Strong year: delivered her commissionings and helped the others.',
    bala: 'Reliable on paperwork, learning the site side.',
    chetan: 'Quick learner who took on more than expected.',
    dev: 'Dependable on the night shift.',
  },
  peerStrengths: 'Always calm on site and explains the work clearly.',
  /** Two more peers answer for Asha, so three do and the person may read them without names. */
  morePeerStrengths: { chetan: 'Reliable on site.', head: 'Good with customers.' },
  /** The only peer answer about Bala: too few for him to read. */
  lonePeerStrengths: 'Keeps the permit file in good order.',
  declineReason: 'Has not worked with Asha this year',
  calibrationReason: 'Peers in the department rate lower',
  praise: 'Great handover on site 4.',
  suggestion: 'Label the cables earlier.',
  kindWords: 'Calm on site and clear about the plan.',
  meetingTopic: 'Plans for next year',
  sharedNote: 'Agreed that Asha leads a site next year.',
  privateNote: 'Worried about her workload in the monsoon.',
  ownNote: 'Would like to talk about a raise.',
} as const;
