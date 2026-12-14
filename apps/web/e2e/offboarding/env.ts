import { join } from 'node:path';

const auth = (name: string) => join(import.meta.dirname, '..', 'org', '.auth', name);

/** Saved sessions of this package's own people (written by setup.spec.ts; git-ignored). */
export const OFF_HR_STATE = auth('off-hr.json');
export const OFF_APPROVER_STATE = auth('off-approver.json');
export const OFF_MANAGER_STATE = auth('off-manager.json');
export const OFF_SCREENS_STATE = auth('off-screens.json');
export const OFF_STORY_STATE = auth('off-story.json');
export const OFF_KEYBOARD_STATE = auth('off-keyboard.json');
export const OFF_TARGET_STATE = auth('off-target.json');
export const OFF_IT_STATE = auth('off-it.json');
export const OFF_OFFICE_STATE = auth('off-office.json');
export const OFF_PAYROLL_STATE = auth('off-payroll.json');
export const OFF_ASIDE_STATE = auth('off-aside.json');
export const OFF_ENDED_STATE = auth('off-ended.json');
export const OFF_ENV_FILE = auth('off-env.json');
/**
 * The server's test clocks (payroll, attendance, leave) as whatever ran before left them. Saved by
 * off-setup, which removes them so this package reads one date everywhere; put back by off-cleanup.
 */
export const OFF_CLOCKS_SAVED = auth('off-clocks-saved.json');

/** Invented people of this package. */
export const OFF_PEOPLE = {
  hr: 'Hemant Demo-Exits',
  approver: 'Asmita Demo-Exits',
  manager: 'Manoj Demo-Exits',
  /** The employee the screens show (an approved resignation). */
  screens: 'Sona Demo-Exits',
  /** The employee of the story: resigns, leaves, downloads the letters. */
  story: 'Lata Demo-Exits',
  /** The employee of the keyboard check (resigns and withdraws). */
  keyboard: 'Kiran Demo-Exits',
  /** The person HR records a termination for. */
  target: 'Tarun Demo-Exits',
  it: 'Ira Demo-Exits',
  office: 'Omkar Demo-Exits',
  payroll: 'Pavan Demo-Exits',
  /** Resigns beside a request they cannot see, which HR then withdraws (set-aside.spec.ts). */
  aside: 'Nitin Demo-Exits',
  /** The same, but HR rejects the resignation and takes the request up again. */
  ended: 'Farah Demo-Exits',
} as const;

export const OFF_IMPORT_REF = 'off-e2e:';
/** Seats of this package (the manager's seat is the others' reporting line). */
export const OFF_SEATS = {
  manager: 'OFF-MGR',
  screens: 'OFF-ENG1',
  story: 'OFF-ENG2',
  keyboard: 'OFF-ENG3',
  target: 'OFF-ENG4',
  aside: 'OFF-ENG5',
  ended: 'OFF-ENG6',
} as const;

export interface OffRunEnv {
  today: string;
  persons: Record<keyof typeof OFF_SEATS, string>;
  users: Record<keyof typeof OFF_PEOPLE, string>;
  /** The approved exit the screens show. */
  screensCase: string;
  /** The story employee's credentials, to sign in again after their access changed. */
  story: { email: string; password: string; secret: string };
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

/** A date as a screen prints it, day first: "8 Dec 2026". Built by hand, not by the app. */
export function dayFirst(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

export const addDays = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
