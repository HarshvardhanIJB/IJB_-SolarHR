/*
 * Which document owner types are about one person. The view `document_persons` (in the vault
 * migration) finds that person for each of the first list, so a legal hold on a person and the
 * person's file see the same documents. `person-links.test.ts` fails when a new owner type is
 * filed under and is in neither list, or is in the first and missing from the view.
 */

/** Owner types whose record is about one person. */
export const PERSON_DOCUMENT_OWNERS = [
  // The owner id is the person.
  'people.person',
  'people.employee',
  'joining.person',
  'benefits.proof',
  'tax.declaration',
  // The owner record names the person.
  'assets.report',
  'attendance.check_in',
  'attendance.punch',
  'benefits.card',
  'expenses.bill',
  'expenses.voucher',
  'leave.request',
  'learning.attempt',
  'learning.certification',
  'offboarding.exit_letter',
  'offers.offer',
  'onboarding.case',
  'payroll.payslip',
  'people.change_request',
  'recruitment.assessment',
  'recruitment.background_check',
  'recruitment.resume_upload',
  'settlements.settlement',
] as const;

/** Owner types whose documents are the company's own: about many people, or about none. */
export const COMPANY_DOCUMENT_OWNERS = [
  'assets.asset',
  // A legal entity's letterhead and seal.
  'core.legal_entity',
  'joining.policy',
  'learning.course_item',
  'payroll.bank_file',
  'payroll.outputs',
  'payroll.register',
  'pettycash.draft',
  // A scheduled report's file: about many people or none, like an export. Its owner is who it was
  // sent to, not whom it is about.
  'reports.delivery',
  'reports.export',
  'settlements.bonus_run',
  'statutory.filing',
  'statutory.muster',
  'statutory.obligation',
  'statutory.register',
  'vault.export',
] as const;
