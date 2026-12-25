import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored with the other `.auth` folders). */
const auth = (name: string) => join(import.meta.dirname, '.auth', `${name}.json`);
export const LEAD_STATE = auth('lead');
export const ASHA_STATE = auth('asha');
export const BALA_STATE = auth('bala');
export const HR_STATE = auth('hr');
/** What setup made: ids the screens are opened by. */
export const IDS_FILE = auth('ids');

/** Every name of this package ends in the suffix and its seats in the prefix, so cleanup finds only its own. */
export const PREFIX = 'LRNB';
export const SUFFIX = 'Demo-Learn';

export const PEOPLE = {
  director: `Meera Rao ${SUFFIX}`,
  head: `Hari Kumar ${SUFFIX}`,
  lead: `Lata Shah ${SUFFIX}`,
  asha: `Asha Pillai ${SUFFIX}`,
  bala: `Bala Menon ${SUFFIX}`,
  chetan: `Chetan Iyer ${SUFFIX}`,
  dev: `Dev Anand ${SUFFIX}`,
  hr: `Hana Hradmin ${SUFFIX}`,
} as const;

export const STORY = {
  /** Done in a session. */
  heightChecks: `Height checks ${SUFFIX}`,
  /** Done by passing its assessment. */
  ladder: `Ladder safety ${SUFFIX}`,
  /** Attended before it was assigned: counted by HR. */
  gate: `Gate checks ${SUFFIX}`,
  rule: `Height checks for technicians ${SUFFIX}`,
  item: 'Ladder checklist',
  place: `Yard ${SUFFIX}`,
  question1: 'Who checks a ladder before use?',
  right1: 'The person about to climb it',
  wrong1: 'Nobody',
  question2: 'Which of these mean a ladder stays on the ground?',
  right2a: 'A cracked rung',
  right2b: 'Missing feet',
  wrong2: 'A label with the date',
} as const;

export interface Ids {
  persons: Record<'lead' | 'asha' | 'bala' | 'dev', string>;
  trainings: { heightChecks: string; ladder: string };
  sessions: { asha: string; bala: string };
  /** Sessions held two days ago, before the training was given to the person. */
  held: { asha: string; bala: string };
}
