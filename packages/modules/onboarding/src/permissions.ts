import { definePermissions, defineTemplateKey } from '@solarhr/core';

/**
 * Permission catalogue of onboarding (WP-17). Granted to the starter roles by `reference.ts`.
 * A candidate holds none of these: they reach their own case because they own it, checked by the
 * services under their own session.
 */
export const onboardingPermissions = definePermissions({
  'onboarding.case.read':
    'See onboarding cases in scope: the queue, what each item holds (identity numbers stay masked) and the history',
  'onboarding.case.manage':
    'Start a case by hand, reopen a step or a case with a reason, fill a case on the candidate’s behalf and record a paper form',
  'onboarding.item.verify':
    'Accept or send back the items of a case (never an item the same person entered)',
  'onboarding.document.read':
    'Open the documents a candidate gave in cases in scope (every opening is logged)',
  'onboarding.settings.manage':
    'Edit the onboarding checklist, wordings, tax heads, insurance rules, settings and the joining forms',
  'onboarding.kit.sign_finance':
    'Fill and sign the finance part of a joiner’s forms in scope (that part only)',
  'onboarding.kit.sign_safety':
    'Fill and sign the safety officer’s part of a joiner’s forms in scope (that part only)',
  'onboarding.kit.sign_it':
    'Fill and sign the IT part of a joiner’s forms in scope (that part only)',
  'onboarding.kit.sign_named':
    'Fill and sign the part of a joiner’s form that names you, as their manager or as a witness',
  'onboarding.identity_form.file_access':
    'Open the PDF of a joining form that carries identity numbers in full (held by no role: the module opens it after its own checks)',
});
export type OnboardingPermission = keyof typeof onboardingPermissions;
export const p = onboardingPermissions;

/** Approval of the identity numbers a joining form prints in full. */
export const KIT_REVEAL_ENTITY = 'onboarding.kit_reveal';

/** Audit entity types. */
export const AUDIT = {
  case: 'onboarding.case',
  item: 'onboarding.item',
  checklist: 'onboarding.checklist',
  settings: 'onboarding.settings',
  form: 'onboarding.form',
} as const;

/** The document owner type of everything a candidate files in a case. */
export const CASE_OWNER_TYPE = 'onboarding.case';

/** Document types of onboarding (checklist items name one of these). */
export const DOCUMENT_TYPES = {
  identity: 'onboarding_identity',
  education: 'onboarding_education',
  employment: 'onboarding_employment',
  other: 'onboarding_other',
  signedForm: 'onboarding_signed_form',
  generatedForm: 'onboarding_form',
  /** A joining form, printed or scanned, that carries identity numbers in full. */
  identityForm: 'onboarding_identity_form',
} as const;

/** Core templates of the four statutory declarations. */
export const FORM_TEMPLATES = {
  pf_declaration: defineTemplateKey('document', 'onboarding_pf_declaration'),
  pf_nomination: defineTemplateKey('document', 'onboarding_pf_nomination'),
  gratuity_nomination: defineTemplateKey('document', 'onboarding_gratuity_nomination'),
  esi_declaration: defineTemplateKey('document', 'onboarding_esi_declaration'),
} as const;

/** Wordings of consents and notices. */
export const WORDING_KINDS = ['background_verification', 'data_protection', 'aadhaar'] as const;
export type WordingKind = (typeof WORDING_KINDS)[number];

/** Purposes of sealed values (core's cipher binds each envelope to one). */
export const DRAFT_PURPOSE = 'onboarding_items.draft';
export const TAX_HEADS_PURPOSE = 'onboarding_tax.heads';
export const TAX_PREVIOUS_PURPOSE = 'onboarding_tax.previous';
export const FORM_DATA_PURPOSE = 'onboarding_forms.data';

/** Permission keys the reference data grants to each starter role. */
export const ROLE_GRANTS: Record<string, string[]> = {
  admin: ['onboarding.*'],
  hr_admin: [
    'onboarding.kit.sign_named',
    'onboarding.case.read',
    'onboarding.case.manage',
    'onboarding.item.verify',
    'onboarding.document.read',
    'onboarding.settings.manage',
    'onboarding.kit.sign_safety',
  ],
  payroll: ['onboarding.kit.sign_finance', 'onboarding.kit.sign_named'],
  // Anybody may be somebody's manager or be asked to witness a signature.
  hiring_manager: ['onboarding.kit.sign_named'],
  interviewer: ['onboarding.kit.sign_named'],
  director: ['onboarding.kit.sign_named'],
  employee: ['onboarding.kit.sign_named'],
  hr_executive: [
    'onboarding.kit.sign_named',
    'onboarding.case.read',
    'onboarding.case.manage',
    'onboarding.item.verify',
    'onboarding.document.read',
  ],
};
