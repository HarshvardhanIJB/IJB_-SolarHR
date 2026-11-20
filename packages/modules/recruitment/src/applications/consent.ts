/**
 * The consent shown to an applicant (data protection). The text, its purpose and version are
 * stored with every application, so what a person agreed to stays on record even when the wording
 * changes later. Bump `version` whenever the wording changes.
 */
export const APPLICATION_CONSENT = {
  version: '2026-11',
  purpose: 'recruitment',
  text: 'I agree that the company may store and use the details and resume I submit to assess my application for this and other suitable openings, and to contact me about them. I can ask for my details to be corrected or deleted at any time.',
} as const;

/** How staff obtained consent when they enter an application for someone. */
export const STAFF_CONSENT_METHODS = ['paper', 'verbal', 'email'] as const;
export type StaffConsentMethod = (typeof STAFF_CONSENT_METHODS)[number];
