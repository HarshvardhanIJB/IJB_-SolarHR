import { join } from 'node:path';

const auth = (name: string) => join(import.meta.dirname, '..', 'org', '.auth', name);

/** Saved sessions the joining checks share (written by setup.spec.ts; the folder is git-ignored). */
export const JNG_HR_STATE = auth('joining-hr.json');
export const JNG_APPROVER_STATE = auth('joining-approver.json');
export const JNG_IT_STATE = auth('joining-it.json');
export const JNG_MANAGER_STATE = auth('joining-manager.json');
export const JNG_EMPLOYEE_STATE = auth('joining-employee.json');
export const jngCandidateState = (key: string) => auth(`joining-candidate-${key}.json`);
/** What the setup worked out for this run (dates, ids), read by the specs. */
export const JNG_ENV_FILE = auth('joining-env.json');

/** Invented people of this package. */
export const PEOPLE = {
  hr: 'Hana Demo-Joining',
  approver: 'Anil Demo-Joining',
  it: 'Ila Demo-Support',
  manager: 'Mira Demo-Manager',
  buddy: 'Bina Demo-Buddy',
} as const;

/** The seats of this package (the joiners' own seats are `JNG-<KEY>`). */
export const JNG_PREFIX = 'JNG';
export const MANAGER_SEAT = 'JNG-MGR';
export const BUDDY_SEAT = 'JNG-BUD';
export const MANAGER_IMPORT_REF = 'joining-e2e:manager';
export const BUDDY_IMPORT_REF = 'joining-e2e:buddy';

export interface DemoJoiner {
  key: string;
  name: string;
  phone: string;
  locationKind?: 'head_office' | 'branch' | 'project_site';
  verified?: boolean;
}
/** Every joiner has an account (they sign in with their phone) and an application on an opening of their own. */
export const JOINERS: Record<string, DemoJoiner> = {
  screens: { key: 'screens', name: 'Sana Demo-Joining', phone: '9000180101' },
  flow: { key: 'flow', name: 'Maya Demo-Joining', phone: '9000180102' },
  keyboard: { key: 'keyboard', name: 'Kiran Demo-Joining', phone: '9000180103' },
  employee: { key: 'employee', name: 'Eshan Demo-Joining', phone: '9000180104' },
  refusal: { key: 'refusal', name: 'Uma Demo-Joining', phone: '9000180105', verified: false },
  absent: { key: 'absent', name: 'Asha Demo-Joining', phone: '9000180106' },
  site: {
    key: 'site',
    name: 'Sunil Demo-Joining',
    phone: '9000180107',
    locationKind: 'project_site',
  },
};
/** Every phone number this package's tests use (what its restore removes, and nothing else). */
export const MY_PHONES = Object.values(JOINERS).map((c) => `+91${c.phone}`);

/** What the setup records for the specs. Dates are the organisation's. */
export interface JoiningRunEnv {
  today: string;
  joiningDate: string;
  validUntil: string;
  joinings: Record<string, string>;
  applications: Record<string, string>;
  persons: Record<string, string>;
  /** The converted employee of the screens: their employment, work email and password for sign-in. */
  employee: { employmentId: string; email: string; password: string; userId: string };
  managerPersonId: string;
  buddyPersonId: string;
  managerUserId: string;
  buddyUserId: string;
}
