/*
 * Plain constants safe to import from browser code.
 */
export const POSH_PACK = 'posh_time_limits';
export const HELPDESK_PACK = 'helpdesk_policy';
export const COUNTRY = 'IN';

/** Approval entity type of a change to a committee (a member added or removed). */
export const COMMITTEE_CHANGE_ENTITY = 'helpdesk.committee_change';

/**
 * Audit entity types. Everything under `confidential.` is written with the matter's id as its entity
 * id and is readable only by the committee of that matter (a policy on core's audit log, migration 0041).
 */
export const AUDIT = {
  helpCase: 'helpdesk.case',
  category: 'helpdesk.category',
  faq: 'helpdesk.faq',
  committee: 'helpdesk.committee',
  matter: 'confidential.case',
  entry: 'confidential.entry',
  party: 'confidential.party',
  access: 'confidential.access',
} as const;

export const EVENTS = {
  caseUpdate: 'helpdesk.case.update',
  caseBreach: 'helpdesk.case.breach',
  confidential: 'helpdesk.confidential.update',
} as const;

/** The one place a confidential notification points: never a matter. */
export const CONFIDENTIAL_PATH = '/staff/confidential';

/** The words of every notification about a confidential matter. Nothing else may be said. */
export const CONFIDENTIAL_NOTICE = {
  title: 'An update in a confidential matter',
  body: 'There is an update in a confidential matter. Open the confidential area to read it.',
} as const;

export const MIN_WORDS_LENGTH = 3;
export const MAX_BODY_LENGTH = 8000;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

/** Every confidential attachment is stored under this prefix with a random key (no matter, name or file name in it). */
export const ATTACHMENT_PREFIX = 'confidential-files/';
