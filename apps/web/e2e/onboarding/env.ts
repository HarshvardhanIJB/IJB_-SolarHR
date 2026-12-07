import { join } from 'node:path';

const auth = (name: string) => join(import.meta.dirname, '..', 'org', '.auth', name);

/** Saved sessions the onboarding checks share (written by setup.spec.ts; the folder is git-ignored). */
export const ONB_HR_STATE = auth('onboarding-hr.json');
export const ONB_APPROVER_STATE = auth('onboarding-approver.json');
export const onbCandidateState = (key: string) => auth(`onboarding-candidate-${key}.json`);
/** What the setup worked out for this run (dates, ids), read by the specs. */
export const ONB_ENV_FILE = auth('onboarding-env.json');

/** Invented people of this package. */
export const PEOPLE = {
  hr: 'Hana Demo-Onboard',
  approver: 'Anil Demo-Onboard',
} as const;

/** This package's own opening and seat (the other packages' tests never apply to them). */
export const ONB_SLUG = 'onboarding-demo-opening';
export const ONB_REQUISITION = 'REQ/E2E-ONB/0001';
export const ONB_SEAT = 'POS-ONB-E2E';

export interface DemoCandidate {
  key: string;
  name: string;
  phone: string;
}
/** Every candidate here has an account (they sign in with their phone) and an application on the opening. */
export const CANDIDATES: Record<string, DemoCandidate> = {
  main: { key: 'main', name: 'Maya Demo-Joiner', phone: '9000070001' },
  esi: { key: 'esi', name: 'Esha Demo-Joiner', phone: '9000070002' },
  screens: { key: 'screens', name: 'Sana Demo-Joiner', phone: '9000070003' },
  assist: { key: 'assist', name: 'Asha Demo-Joiner', phone: '9000070004' },
  keyboard: { key: 'keyboard', name: 'Kiran Demo-Joiner', phone: '9000070005' },
  other: { key: 'other', name: 'Omar Demo-Joiner', phone: '9000070006' },
};
/** Every phone number this package's tests use (what its restore removes, and nothing else). */
export const MY_PHONES = Object.values(CANDIDATES).map((c) => `+91${c.phone}`);

/** What the setup records for the specs. Dates are the organisation's. */
export interface OnboardingRunEnv {
  joiningDate: string;
  validUntil: string;
  applications: Record<string, string>;
  cases: Record<string, string>;
  users: Record<string, string>;
  /** Items of the "screens" case the desk screens look at. */
  documentPendingOriginal: string;
}

/**
 * When the "screens" candidate's consents are stored as given (set by the setup), so the line "You agreed on
 * <date>" is as long on every day the tests run (two digits for the day).
 */
export const FIXED_CONSENT_TIME = '2026-11-28T10:30:00.000Z';
