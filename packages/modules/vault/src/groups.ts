import type { FileGroup } from './constants';

/*
 * Where a held document sits in a person's file. By what kind of record owns it and its document
 * type; anything new and unmapped shows under "other", so nothing held is ever left out.
 */

const BY_TYPE: Record<string, FileGroup> = {
  identity_proof: 'identity',
  education_certificate: 'identity',
  professional_licence: 'identity',
  onboarding_identity: 'identity',
  onboarding_education: 'identity',
  onboarding_employment: 'identity',
  offers_offer_letter: 'offer',
  offers_appointment_letter: 'offer',
  offer_letter: 'offer',
  onboarding_form: 'statutory',
  onboarding_signed_form: 'statutory',
  joining_letter: 'letters',
  hr_letter: 'letters',
  movement_letter: 'letters',
  pay_revision_letter: 'letters',
  incentive_statement: 'pay',
  exit_letter: 'exit',
};

const BY_OWNER: Record<string, FileGroup> = {
  'offers.offer': 'offer',
  'joining.person': 'joining',
  'onboarding.case': 'joining',
  'payroll.payslip': 'pay',
  'tax.declaration': 'pay',
  'settlements.settlement': 'exit',
  'offboarding.exit_letter': 'exit',
};

export function groupOf(ownerType: string, typeKey: string, kit = false): FileGroup {
  // The company's own joining kit is filed under the same types as the statutory forms.
  if (kit) return 'joining';
  return BY_TYPE[typeKey] ?? BY_OWNER[ownerType] ?? 'other';
}
