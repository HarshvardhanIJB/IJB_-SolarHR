import { defineTemplateKey } from '@solarhr/core';

/** Fixed names of the offboarding module (no policy value lives here: that is the pack's). */

export const RESIGNATION_ENTITY = 'offboarding.resignation';
export const SEPARATION_ENTITY = 'offboarding.separation';
/** Termination, retrenchment, dismissal: hidden from their person until decided (engine option). */
export const TERMINATION_ENTITY = 'offboarding.termination';
export const CHANGE_ENTITY = 'offboarding.change';
export const AUDIT = { case: 'offboarding.exit_case', change: 'offboarding.exit_change' } as const;

export const POLICY_PACK = 'offboarding_policy';
export const COUNTRY = 'IN';

export const LETTER_DOCUMENT_TYPE = 'exit_letter';
/** Letter template keys the letters read; offboarding's reference data supplies each one. */
export const LETTER_TEMPLATES = {
  relieving: defineTemplateKey('document', 'offboarding_relieving_letter'),
  experience: defineTemplateKey('document', 'offboarding_experience_letter'),
  termination: defineTemplateKey('document', 'offboarding_abandonment_letter'),
} as const;

/** The gate offboarding puts in front of settlements (registered on import). */
export const CLEARANCE_GATE = 'offboarding.clearance';

/** The employment end reason an exit writes: neutral, any employment read may return it. */
export const EXIT_END_REASON = 'Exit';

/** The pseudo item of the checklist that is WP-55's asset clearance, never a tick box. */
export const ASSETS_ITEM = 'assets';

/* Absent without notice: a case for a person who stops coming to work without resigning. */
export const ABSENCE_RETURN_ENTITY = 'offboarding.absence_return';
/** How a month of an absence is paid: asked by one person, agreed by another. */
export const ABSENCE_PAY_ENTITY = 'offboarding.absence_pay';
export const ABSENCE_AUDIT = 'offboarding.absence_case';
export const ABSENCE_POLICY_PACK = 'absence_policy';
/** The document type of notices, proofs, replies and decisions. */
export const ABSENCE_DOCUMENT_TYPE = 'absence_record';
export const ABSENCE_ADDRESS_SEAL = 'offboarding.absence_address';
export const ABSENCE_REPLY_SEAL = 'offboarding.absence_reply';
export const ABSENCE_ENQUIRY_SEAL = 'offboarding.absence_enquiry';
/** Notice templates by kind; a company edits their wording in Settings. */
export const ABSENCE_NOTICE_TEMPLATE_KEYS = {
  first: defineTemplateKey('document', 'offboarding_absence_notice_first'),
  reminder: defineTemplateKey('document', 'offboarding_absence_notice_reminder'),
  final: defineTemplateKey('document', 'offboarding_absence_notice_final'),
} as const;
