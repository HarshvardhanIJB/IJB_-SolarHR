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
export const LETTER_TEMPLATES = {
  relieving: 'offboarding_relieving_letter',
  experience: 'offboarding_experience_letter',
} as const;

/** The end reason offboarding writes on the employment it ends (and looks for when it takes it back). */
export const endReasonOf = (reason: string) => `Exit: ${reason}`;

/** The pseudo item of the checklist that is WP-55's asset clearance, never a tick box. */
export const ASSETS_ITEM = 'assets';
