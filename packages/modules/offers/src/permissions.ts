import { definePermissions, defineTemplateKey } from '@solarhr/core';

/**
 * Permission catalogue of the offers module (WP-16). Granted to starter roles by `reference.ts`.
 * Revealing an offered or current salary uses core's `sensitive.salary.reveal` in scope; reading the
 * peers' comparison needs compensation's `compensation.pay.read`.
 */
export const offersPermissions = definePermissions({
  'offers.offer.read':
    'See offers in scope (amounts stay masked), their versions, history and letters',
  'offers.offer.manage':
    'Build and submit salary proposals, send offers, make revisions and withdraw offers in scope',
  'offers.appointment.issue': 'Issue appointment letters for accepted offers in scope',
  'offers.terms.read':
    'Read the agreed terms of an accepted offer for joining (including the pay, for machine use)',
  'offers.settings.manage': 'Change how long offers stay open and when reminders go',
});
export type OffersPermission = keyof typeof offersPermissions;
export const p = offersPermissions;

/** Approval entity types. The workflows are data (reference.ts, edited by approvals managers). */
export const OFFER_APPROVAL = 'offers.offer_version';
export const OFFER_WITHDRAWAL_APPROVAL = 'offers.offer_withdrawal';
export const OFFER_EXTENSION_APPROVAL = 'offers.offer_extension';

export const OFFER_WORKFLOW_NAME = 'Offer approval (by grade and exceptions, demo)';
export const WITHDRAWAL_WORKFLOW_NAME = 'Withdrawal of an accepted offer (demo)';
export const EXTENSION_WORKFLOW_NAME = 'Longer validity of a sent offer (demo)';
/** Director approval applies to grades at or above this rank (0 = C-Suite, 3 = L3). Demo value in the workflow data. */
export const DEMO_DIRECTOR_GRADE_RANK = 3;

/** Audit entity types. */
export const AUDIT = {
  offer: 'offers.offer',
  version: 'offers.offer_version',
  settings: 'offers.settings',
  appointment: 'offers.appointment_letter',
  extension: 'offers.offer_extension',
} as const;

/** Document owner type of offers and appointment letters (the owner registry in core). */
export const OFFER_OWNER_TYPE = 'offers.offer';

export const OFFER_LETTER_TEMPLATE = defineTemplateKey('document', 'offers_offer_letter');
export const APPOINTMENT_LETTER_TEMPLATE = defineTemplateKey(
  'document',
  'offers_appointment_letter',
);
export const OFFER_LETTER_DOCUMENT_TYPE = 'offers_offer_letter';
export const APPOINTMENT_LETTER_DOCUMENT_TYPE = 'offers_appointment_letter';

/** Message template keys (candidate messages, WP-14's service). */
export const OFFER_MESSAGE_KEYS = {
  sentEmail: defineTemplateKey('message', 'offer_sent'),
  sentSms: defineTemplateKey('message', 'offer_sent_sms'),
  reminderEmail: defineTemplateKey('message', 'offer_reminder'),
  reminderSms: defineTemplateKey('message', 'offer_reminder_sms'),
  extendedEmail: defineTemplateKey('message', 'offer_extended'),
  extendedSms: defineTemplateKey('message', 'offer_extended_sms'),
} as const;

/** Purposes of sealed values (core's cipher binds each envelope to one). */
export const PAY_PURPOSE = 'offer_versions.annual_pay';
export const CURRENT_PAY_PURPOSE = 'offer_versions.current_pay';
export const BREAKDOWN_PURPOSE = 'offer_versions.breakdown';
export const WORDING_PURPOSE = 'offer_versions.wording';
export const LETTER_SOURCE_PURPOSE = 'offer_versions.letter_source';

/** Permission keys the reference data grants to each starter role. */
export const ROLE_GRANTS: Record<string, string[]> = {
  admin: ['offers.*'],
  hr_admin: [
    'offers.offer.read',
    'offers.offer.manage',
    'offers.appointment.issue',
    'offers.terms.read',
    'offers.settings.manage',
  ],
  hr_executive: ['offers.offer.read', 'offers.offer.manage', 'offers.appointment.issue'],
  hiring_manager: ['offers.offer.read'],
  // Directors decide on exceptions and senior grades, so they may see the amounts (every reveal is logged).
  director: ['offers.offer.read', 'sensitive.salary.reveal'],
  payroll: ['offers.offer.read', 'offers.terms.read'],
};
