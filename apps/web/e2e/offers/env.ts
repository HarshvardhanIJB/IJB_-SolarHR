import { join } from 'node:path';

const auth = (name: string) => join(import.meta.dirname, '..', 'org', '.auth', name);

/** Saved sessions the offers screen checks share (written by setup.spec.ts; the folder is git-ignored). */
export const OFFERS_HR_STATE = auth('offers-hr.json');
export const OFFERS_APPROVER_STATE = auth('offers-approver.json');
export const OFFERS_CANDIDATE_STATE = auth('offers-candidate.json');
/** What the setup worked out for this run (dates, amounts, ids), read by the specs. */
export const OFFERS_ENV_FILE = auth('offers-env.json');

/** Invented people of this package. */
export const PEOPLE = {
  hr: 'Hana Demo-Offers',
  approver: 'Anil Demo-Offers',
  director: 'Dina Demo-Offers',
} as const;

/** This package's own opening (the other packages' tests never apply to it). */
export const OFFERS_SLUG = 'offers-demo-opening';
export const OFFERS_REQUISITION = 'REQ/E2E-OFR/0001';
/** The seat of this package's own. */
export const OFFERS_SEAT = 'POS-OFR-E2E';

export interface DemoCandidate {
  key: string;
  name: string;
  phone: string;
}
/** Every candidate here has an account (they sign in with their phone) and an application on the opening. */
export const CANDIDATES: Record<string, DemoCandidate> = {
  main: { key: 'main', name: 'Meera Demo-Offer', phone: '9000060001' },
  revision: { key: 'revision', name: 'Rohan Demo-Offer', phone: '9000060002' },
  wage: { key: 'wage', name: 'Wanda Demo-Offer', phone: '9000060003' },
  expiry: { key: 'expiry', name: 'Esha Demo-Offer', phone: '9000060004' },
  draft: { key: 'draft', name: 'Priya Demo-Draft', phone: '9000060005' },
  pending: { key: 'pending', name: 'Pavan Demo-Pending', phone: '9000060006' },
  sent: { key: 'sent', name: 'Sunil Demo-Sent', phone: '9000060007' },
  other: { key: 'other', name: 'Olga Demo-Other', phone: '9000060008' },
  keyboard: { key: 'keyboard', name: 'Kiran Demo-Keyboard', phone: '9000060009' },
};
/** Every phone number this package's tests use (what its restore removes, and nothing else). */
export const MY_PHONES = Object.values(CANDIDATES).map((c) => `+91${c.phone}`);

/** What the setup records for the specs. Money is paise as text; dates are the organisation's. */
export interface OffersRunEnv {
  joiningDate: string;
  validUntil: string;
  /** In the band and in the budget. */
  goodPay: string;
  /** In the band, over the requisition budget. */
  overBudgetPay: string;
  /** Above the band (and over the budget). */
  overBandPay: string;
  /** Far below the band: the fixed allowances break the wage rule. */
  lowPay: string;
  seatTitle: string;
  gradeCode: string;
  applications: Record<string, string>;
  offers: Record<string, string>;
}
