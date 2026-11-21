import { join } from 'node:path';

const auth = (name: string) => join(import.meta.dirname, '..', 'org', '.auth', name);

/** Saved sessions the interview screen checks share (written by setup.spec.ts; the folder is git-ignored). */
export const INTERVIEWS_HR_STATE = auth('interviews-hr.json');
export const INTERVIEWS_PANEL_STATE = auth('interviews-panel.json');
export const INTERVIEWS_CANDIDATE_STATE = auth('interviews-candidate.json');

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

/**
 * The people of the demo, all on this package's own opening and all under phone numbers of this
 * package's own (nothing here is shared with, or deleted from, another package's data).
 */
export interface DemoPerson {
  key: string;
  name: string;
  phone: string;
  email: string;
  experience: number;
  location: string;
  solar: number | null;
  stage: 'new' | 'screening' | 'interview' | 'offer' | 'rejected';
}
export const PERSONS: Record<string, DemoPerson> = {
  anita: {
    key: 'anita',
    name: 'Anita Demo-Rao',
    phone: '9000040001',
    email: 'anita.rao@example.test',
    experience: 6,
    location: 'Pune',
    solar: 5,
    stage: 'new',
  },
  bilal: {
    key: 'bilal',
    name: 'Bilal Demo-Khan',
    phone: '9000040002',
    email: 'bilal.khan@example.test',
    experience: 3,
    location: 'Ahmedabad',
    solar: null,
    stage: 'new',
  },
  chitra: {
    key: 'chitra',
    name: 'Chitra Demo-Nair',
    phone: '9000040003',
    email: 'chitra.nair@example.test',
    experience: 8,
    location: 'Surat',
    solar: 6,
    stage: 'screening',
  },
  dev: {
    key: 'dev',
    name: 'Dev Demo-Patel',
    phone: '9000040004',
    email: 'dev.patel@example.test',
    experience: 4,
    location: 'Vadodara',
    solar: 2,
    stage: 'screening',
  },
  esha: {
    key: 'esha',
    name: 'Esha Demo-Menon',
    phone: '9000040005',
    email: 'esha.menon@example.test',
    experience: 5,
    location: 'Mumbai',
    solar: 4,
    stage: 'interview',
  },
  farhan: {
    key: 'farhan',
    name: 'Farhan Demo-Shaikh',
    phone: '9000040006',
    email: 'farhan.shaikh@example.test',
    experience: 7,
    location: 'Pune',
    solar: 3,
    stage: 'offer',
  },
  gita: {
    key: 'gita',
    name: 'Gita Demo-Iyer',
    phone: '9000040007',
    email: 'gita.iyer@example.test',
    experience: 2,
    location: 'Nashik',
    solar: null,
    stage: 'rejected',
  },
};
/** Every phone number this package's tests use (what its restore removes, and nothing else). */
export const MY_PHONES = [
  ...Object.values(PERSONS).map((p) => `+91${p.phone}`),
  `+91${FLAGGED.phone}`,
  `+91${CLEAR.phone}`,
  ...['9000020001', '9000020002', '9000020003', '9000020004', '9000020005', '9000020006'].map(
    (n) => `+91${n}`,
  ),
];
