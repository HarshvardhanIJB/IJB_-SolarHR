import { join } from 'node:path';

const auth = (name: string) => join(import.meta.dirname, '..', 'org', '.auth', name);

/** Saved sessions of this package's own people (written by setup.spec.ts; git-ignored). */
export const ABSENCE_HR_STATE = auth('absence-hr.json');
export const ABSENCE_PERSON_STATE = auth('absence-person.json');
/** Invented people of this package. */
export const ABSENCE_PEOPLE = {
  hr: 'Hetvi Demo-Absence',
  /** The person who has stopped coming. */
  person: 'Arvind Demo-Absence',
} as const;
export const ABSENCE_IMPORT_REF = 'absence-e2e:';
export const ABSENCE_SEAT = 'ABS-ENG1';
/** Days before today the person last attended. */
export const LAST_ATTENDED_AGO = 9;
