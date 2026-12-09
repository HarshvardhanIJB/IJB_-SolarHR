import { join } from 'node:path';

const auth = (name: string) => join(import.meta.dirname, '..', 'org', '.auth', name);

/** Saved sessions of this package's own people (written by setup.spec.ts; git-ignored). */
export const AST_HR_STATE = auth('ast-hr.json');
export const AST_APPROVER_STATE = auth('ast-approver.json');
export const AST_HOLDER_STATE = auth('ast-holder.json');
export const AST_SCREENS_STATE = auth('ast-screens.json');
export const AST_ENV_FILE = auth('ast-env.json');

/** Invented people of this package. */
export const AST_PEOPLE = {
  hr: 'Hema Demo-Assets',
  approver: 'Arun Demo-Assets',
  /** The employee the screens show. */
  screens: 'Sia Demo-Assets',
  /** The employee of the story (and the one it ends for). */
  story: 'Aarav Demo-Assets',
  /** The employee of the keyboard check. */
  keyboard: 'Kavya Demo-Assets',
} as const;

export const AST_IMPORT_REF = 'ast-e2e:';
export const AST_SEATS = {
  hr: 'AST-HR',
  approver: 'AST-APR',
  screens: 'AST-ENG1',
  story: 'AST-ENG2',
  keyboard: 'AST-ENG3',
} as const;
export const AST_KIT = 'AST field kit';
/** Tags sort before the demo stock, so a kit picks this package's own equipment. */
export const AST_TAG = 'A0-AST';

export interface AstRunEnv {
  today: string;
  persons: Record<keyof typeof AST_SEATS, string>;
  /** Records the screens open. */
  screens: {
    assetId: string;
    changeId: string;
    moveId: string;
    /**
     * The day the change request was asked, as the screens print it. The database stamps it with its
     * own clock, which a pinned test date (`E2E_PIN_NOW`) does not move, so it is read, not assumed.
     */
    changeAskedOn: string;
  };
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sept',
  'Oct',
  'Nov',
  'Dec',
];

/** A date as a screen has to print it, day first: "8 Dec 2026". Built by hand, not by the app. */
export function dayFirst(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

export const addDays = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * The birthday and joining dates the setup gives, all relative to the organisation's today, so the
 * celebration list has the same people on any day: Sia's birthday in 3 days, Aarav's today (kept
 * private), Kavya four years at the company in 5 days, Arun joined 10 days ago.
 */
export const celebrationDates = (today: string) => ({
  siaBirthday: `1992-${addDays(today, 3).slice(5)}`,
  aaravBirthday: `1992-${today.slice(5)}`,
  kavyaJoined: `${Number(addDays(today, 5).slice(0, 4)) - 4}-${addDays(today, 5).slice(5)}`,
  arunJoined: addDays(today, -10),
});

/** When the equipment was bought: the 1st of this month a year ago, so it is 12 months old. */
export const boughtOn = (today: string) =>
  `${Number(today.slice(0, 4)) - 1}-${today.slice(5, 7)}-01`;
