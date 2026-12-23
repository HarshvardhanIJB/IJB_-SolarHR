import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored with the other `.auth` folders). */
const auth = (name: string) => join(import.meta.dirname, '.auth', `${name}.json`);
export const ASHA_STATE = auth('asha');
export const BALA_STATE = auth('bala');
export const DESK_STATE = auth('desk');
export const HR_STATE = auth('hr');
export const ADMIN_STATE = auth('admin');
export const CHAIR_STATE = auth('chair');
export const MEMBER_STATE = auth('member');
export const EXTERNAL_STATE = auth('external');
/** Written by the flow: the matter it raised (id, reference, the words), read by the hidden check. */
export const MATTER_FILE = auth('matter');

/** Every invented name of this package ends in the suffix, so cleanup finds exactly its own rows. */
export const SUFFIX = 'Demo-Help';

export const PEOPLE = {
  asha: `Asha Pillai ${SUFFIX}`,
  bala: `Bala Menon ${SUFFIX}`,
  desk: `Dina Deskhand ${SUFFIX}`,
  hr: `Hana Hradmin ${SUFFIX}`,
  admin: `Arjun Adminhand ${SUFFIX}`,
  chair: `Chitra Chairperson ${SUFFIX}`,
  member: `Mohan Member ${SUFFIX}`,
  external: `Esha Externalmember ${SUFFIX}`,
} as const;

/** The words of the story: what the screens and the flow assert. */
export const STORY = {
  faqTitle: `Where do I find my payslip ${SUFFIX}`,
  faqBody: 'Open Pay, then My payslips. It appears on the last working day of the month.',
  subject: `My payslip for March is missing ${SUFFIX}`,
  question: 'I cannot find the March payslip anywhere in the portal.',
  reply: 'Which legal entity are you paid from?',
  answer: 'From the Mumbai entity.',
  note: 'Internal: payroll confirms March was published late.',
  words:
    'On the 20th of last month a colleague said something to me at the site office that I want the committee to know about.',
  notice:
    'A complaint has been made against you. You are asked to reply within the time the committee sets.',
  replyToNotice: 'I have read the notice and I will answer it in writing.',
} as const;

/** A line of the story made unique per project (desktop and phone run the same flow): the suffix stays last. */
export const tagged = (text: string, tag: string): string =>
  text.endsWith(SUFFIX) ? `${text.slice(0, -SUFFIX.length)}${tag} ${SUFFIX}` : `${text} ${tag}`;
