/*
 * Which held files may carry an identity or account number in full. A masked export leaves those
 * out and lists them. It works the other way round from a list of the risky ones: only a kind
 * known to carry none is let through, so a new kind of file is withheld until someone says so.
 */

const WITHOUT_NUMBERS = new Set([
  // Letters the company writes.
  'hr_letter',
  'offer_letter',
  'offers_offer_letter',
  'offers_appointment_letter',
  'movement_letter',
  'pay_revision_letter',
  'joining_letter',
  'exit_letter',
  'incentive_statement',
  // Policies, undertakings and the joining report.
  'signed_policy',
  'joining_policy',
  'joining_acknowledgement',
  'joining_report',
  // Certificates.
  'education_certificate',
  'onboarding_education',
  'professional_licence',
  'learning_certificate',
  'learning_pass_certificate',
]);

/**
 * `kit`: a page of the company's joining kit, which prints numbers masked unless filed apart. A
 * scan of one is another matter: the sheet may have been filled in by hand.
 */
export function holdsNumbers(typeKey: string, kit: boolean, onPaper: boolean): boolean {
  if (typeKey === 'onboarding_identity_form') return true;
  if (kit) return onPaper;
  return !WITHOUT_NUMBERS.has(typeKey);
}
