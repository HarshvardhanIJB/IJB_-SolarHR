import { decidesInline, isBulkSafe } from '@solarhr/module-home/pure';

/*
 * The one mapping from a kind of approval (the engine's entity type) to its words and to the module
 * screen where it is decided: every approval in the inbox, every home row and every notice of an
 * approval reads from here. A module that registers a new approval entity type adds ONE entry below
 * (and its three lines in `home.json` under `inbox.kinds.<key>`): `kinds.test.ts` fails until it
 * does. The entity type itself (`offers.offer_version`) is never shown; `key` names the words.
 *
 * `screen` is where the module decides it (entityId is the engine's record id for the request).
 * Whether a kind is decided in the inbox or only on that screen, and whether it may be approved in
 * bulk, comes from the home package's two short lists (`pure/kinds.ts`), which the server enforces.
 */

export type ModuleKey =
  | 'leave'
  | 'attendance'
  | 'period_close'
  | 'payroll'
  | 'expenses'
  | 'hiring'
  | 'offers'
  | 'joining'
  | 'people'
  | 'org'
  | 'compensation'
  | 'rules'
  | 'templates'
  | 'assets'
  | 'movements'
  | 'offboarding'
  | 'performance'
  | 'company'
  | 'access'
  | 'helpdesk'
  | 'timesheets'
  | 'petty_cash'
  | 'benefits'
  | 'engagement'
  | 'vault';

export interface ApprovalKindDef {
  /** Message key part: `inbox.kinds.<key>.name|needs`. */
  key: string;
  module: ModuleKey;
  /** The module's own screen for this request, or null when it has none. */
  screen: (entityId: string) => string | null;
}

const to = (path: string) => () => path;

export const APPROVAL_KINDS: Readonly<Record<string, ApprovalKindDef>> = {
  'leave.request': { key: 'leave_request', module: 'leave', screen: to('/staff/leave/requests') },
  'leave.cancellation': {
    key: 'leave_cancellation',
    module: 'leave',
    screen: to('/staff/leave/requests'),
  },
  'leave.adjustment': {
    key: 'leave_adjustment',
    module: 'leave',
    screen: to('/staff/leave/balances'),
  },
  'leave.holiday_calendar': {
    key: 'leave_holiday_calendar',
    module: 'leave',
    screen: to('/staff/leave/holidays'),
  },
  'leave.request_two_step': {
    key: 'leave_request_two_step',
    module: 'leave',
    screen: to('/staff/leave/requests'),
  },
  'leave.override': { key: 'leave_override', module: 'leave', screen: to('/staff/leave/requests') },
  'leave.override_two_step': {
    key: 'leave_override_two_step',
    module: 'leave',
    screen: to('/staff/leave/requests'),
  },
  'leave.posting': {
    key: 'leave_posting',
    module: 'leave',
    screen: to('/staff/leave/settings'),
  },
  'leave.type_change': {
    key: 'leave_type_change',
    module: 'leave',
    screen: to('/staff/leave/types'),
  },
  'leave.year_start': {
    key: 'leave_year_start',
    module: 'leave',
    screen: to('/staff/leave/settings'),
  },
  'leave.year_end': { key: 'leave_year_end', module: 'leave', screen: to('/staff/leave/year-end') },
  'leave.encashment': {
    key: 'leave_encashment',
    module: 'leave',
    screen: to('/staff/leave/year-end'),
  },
  'attendance.regularisation': {
    key: 'attendance_regularisation',
    module: 'attendance',
    screen: to('/staff/attendance/regularisations'),
  },
  'attendance.holiday_work': {
    key: 'attendance_holiday_work',
    module: 'attendance',
    screen: to('/staff/attendance/holiday-work'),
  },
  'attendance.duty_request': {
    key: 'attendance_duty_request',
    module: 'attendance',
    screen: to('/staff/attendance/extra-work'),
  },
  'attendance.location_retention': {
    key: 'attendance_location_retention',
    module: 'attendance',
    screen: to('/staff/attendance/settings'),
  },
  'attendance.device_import': {
    key: 'attendance_device_import',
    module: 'attendance',
    screen: to('/staff/attendance/devices'),
  },
  'attendance.device_rule': {
    key: 'attendance_device_rule',
    module: 'attendance',
    screen: to('/staff/attendance/devices'),
  },
  'period_close.close': {
    key: 'period_close_close',
    module: 'period_close',
    screen: to('/staff/attendance/periods'),
  },
  'period_close.reopen': {
    key: 'period_close_reopen',
    module: 'period_close',
    screen: to('/staff/attendance/periods'),
  },
  'period_close.overtime': {
    key: 'period_close_overtime',
    module: 'period_close',
    screen: to('/staff/attendance/overtime'),
  },
  'period_close.adjustment': {
    key: 'period_close_adjustment',
    module: 'period_close',
    screen: to('/staff/attendance/periods'),
  },
  'payroll.run_verification': {
    key: 'payroll_run_verification',
    module: 'payroll',
    screen: (id) => `/staff/payroll/runs/${id}`,
  },
  'payroll.run_approval': {
    key: 'payroll_run_approval',
    module: 'payroll',
    screen: (id) => `/staff/payroll/runs/${id}`,
  },
  'payroll.adjustment': {
    key: 'payroll_adjustment',
    module: 'payroll',
    screen: to('/staff/payroll'),
  },
  'payroll.hold': { key: 'payroll_hold', module: 'payroll', screen: to('/staff/payroll') },
  // Decided on its own screen, never inline or in bulk: the entity id is the bank file, and the page
  // behind this address finds its run and opens that run's bank page.
  // Claims move money: decided on the claim's own screen (with its bills and trail), never inline or in bulk.
  'expenses.claim': {
    key: 'expenses_claim',
    module: 'expenses',
    screen: (id) => `/staff/expenses/claims/${id}`,
  },
  'expenses.emergency_claim': {
    key: 'expenses_emergency_claim',
    module: 'expenses',
    screen: (id) => `/staff/expenses/claims/${id}`,
  },
  // Switching bill reading on: decided on the settings tab, under the sentence saying where images go.
  'expenses.bill_reader_switch': {
    key: 'expenses_bill_reader_switch',
    module: 'expenses',
    screen: to('/staff/expenses/settings?tab=photos'),
  },
  // Trips (WP-42) are decided on the trip's own screen: its route, entitlement and what is above it.
  'travel.trip': {
    key: 'travel_trip',
    module: 'expenses',
    screen: (id) => `/staff/travel/${id}`,
  },
  // Actuals that are not what was approved (other dates, more money, no bill) go back to the manager.
  'travel.actuals': {
    key: 'travel_actuals',
    module: 'expenses',
    screen: (id) => `/staff/travel/${id}`,
  },
  // An incentive cycle is verified and approved on its own screen, where the people and the working are.
  'incentives.cycle_verification': {
    key: 'incentives_cycle_verification',
    module: 'payroll',
    screen: (id) => `/staff/incentives/cycles/${id}`,
  },
  'incentives.cycle_approval': {
    key: 'incentives_cycle_approval',
    module: 'payroll',
    screen: (id) => `/staff/incentives/cycles/${id}`,
  },
  // An enrolment changes what payroll takes: decided on its record, with the proofs and the share.
  'benefits.enrolment': {
    key: 'benefits_enrolment',
    module: 'benefits',
    screen: (id) => `/staff/benefits/enrolments/${id}`,
  },
  // Both move the tax a pay run deducts: decided on their own screens, never inline or in bulk.
  'tax.declaration_window': {
    key: 'tax_declaration_window',
    module: 'payroll',
    screen: to('/staff/tax/settings'),
  },
  'tax.regime_reopen': {
    key: 'tax_regime_reopen',
    module: 'payroll',
    screen: to('/staff/tax/verify'),
  },
  // It decides the tax of the coming pay runs: decided on the import's own screen, with the totals.
  'opening_pay.batch': {
    key: 'opening_pay_batch',
    module: 'payroll',
    screen: (id) => `/staff/payroll/opening/batches/${id}`,
  },
  // A loan, and a change to one, are decided on the loan's Record.
  'loans.loan': {
    key: 'loans_loan',
    module: 'payroll',
    screen: (id) => `/staff/loans/${id}`,
  },
  'loans.change': {
    key: 'loans_change',
    module: 'payroll',
    screen: (id) => `/staff/loans/changes/${id}`,
  },
  // A change to a goal after its lock date: decided on its own screen, where the before and after are.
  'engagement.award': {
    key: 'engagement_award',
    module: 'engagement',
    screen: to('/staff/recognition/awards'),
  },
  'performance.goal_change': {
    key: 'performance_goal_change',
    module: 'performance',
    screen: (id) => `/staff/performance/goals/changes/${id}`,
  },
  // Who sits on a committee: decided on the committees screen, never inline or in bulk.
  'helpdesk.committee_change': {
    key: 'helpdesk_committee_change',
    module: 'helpdesk',
    screen: to('/staff/settings/committees'),
  },
  // Petty cash (WP-43) is money: decided on its own screens, never inline or in bulk.
  'pettycash.float_change': {
    key: 'pettycash_float_change',
    module: 'petty_cash',
    screen: (id) => `/staff/petty-cash/changes/${id}`,
  },
  'pettycash.cancellation': {
    key: 'pettycash_cancellation',
    module: 'petty_cash',
    screen: (id) => `/staff/petty-cash/changes/${id}`,
  },
  'pettycash.settings': {
    key: 'pettycash_settings',
    module: 'petty_cash',
    screen: (id) => `/staff/petty-cash/changes/${id}`,
  },
  'pettycash.voucher': {
    key: 'pettycash_voucher',
    module: 'petty_cash',
    screen: (id) => `/staff/petty-cash/payments/${id}`,
  },
  'pettycash.variance': {
    key: 'pettycash_variance',
    module: 'petty_cash',
    screen: (id) => `/staff/petty-cash/days/${id}`,
  },
  'pettycash.replenishment': {
    key: 'pettycash_replenishment',
    module: 'petty_cash',
    screen: (id) => `/staff/petty-cash/replenishments/${id}`,
  },
  'payroll.bank_file_release': {
    key: 'payroll_bank_file_release',
    module: 'payroll',
    screen: (id) => `/staff/payroll/bank-files/${id}`,
  },
  // A change to how the payslip, register or statement looks: decided where its preview is.
  'payroll.document_layout_change': {
    key: 'payroll_document_layout',
    module: 'payroll',
    screen: (id) => `/staff/payroll/settings/documents?change=${id}`,
  },
  // Decided on its own screen, never inline or in bulk: the entity id is the challan record, and the
  // page behind this address finds its obligation and opens the filing page with the record on it.
  'statutory.challan': {
    key: 'statutory_challan',
    module: 'payroll',
    screen: (id) => `/staff/compliance/challans/${id}`,
  },
  'settlements.settlement_verification': {
    key: 'settlements_settlement_verification',
    module: 'payroll',
    screen: (id) => `/staff/payroll/settlements/${id}`,
  },
  'settlements.settlement_approval': {
    key: 'settlements_settlement_approval',
    module: 'payroll',
    screen: (id) => `/staff/payroll/settlements/${id}`,
  },
  'settlements.bonus_run_approval': {
    key: 'settlements_bonus_run_approval',
    module: 'payroll',
    screen: (id) => `/staff/payroll/bonus/${id}`,
  },
  'recruitment.requisition': {
    key: 'recruitment_requisition',
    module: 'hiring',
    screen: (id) => `/staff/hiring/requisitions/${id}`,
  },
  'recruitment.hiring_decision': {
    key: 'recruitment_hiring_decision',
    module: 'hiring',
    screen: to('/staff/hiring/candidates'),
  },
  'offers.offer_version': {
    key: 'offers_offer_version',
    module: 'offers',
    screen: to('/staff/hiring/offers'),
  },
  'offers.offer_withdrawal': {
    key: 'offers_offer_withdrawal',
    module: 'offers',
    screen: to('/staff/hiring/offers'),
  },
  'offers.offer_extension': {
    key: 'offers_offer_extension',
    module: 'offers',
    screen: to('/staff/hiring/offers'),
  },
  'joining.conversion': {
    key: 'joining_conversion',
    module: 'joining',
    screen: to('/staff/joining'),
  },
  'joining.probation_decision': {
    key: 'joining_probation_decision',
    module: 'joining',
    screen: to('/staff/people/probation'),
  },
  'people.identifier_change': {
    key: 'people_identifier_change',
    module: 'people',
    screen: to('/staff/people'),
  },
  'people.bank_change': {
    key: 'people_bank_change',
    module: 'people',
    screen: to('/staff/people'),
  },
  'people.overtime_class': {
    key: 'people_overtime_class',
    module: 'people',
    screen: to('/staff/people'),
  },
  'people.profile_change': {
    key: 'people_profile_change',
    module: 'people',
    screen: (id) => `/staff/people/changes/${id}`,
  },
  // Each is decided on its own screen, where the before and after (or the figures) are.
  'movements.move': {
    key: 'movements_move',
    module: 'movements',
    screen: (id) => `/staff/people/moves/${id}`,
  },
  // An exit is decided on its case, where the notice, the last working day and the release are.
  'offboarding.resignation': {
    key: 'offboarding_resignation',
    module: 'offboarding',
    screen: (id) => `/staff/people/exits/${id}`,
  },
  'offboarding.termination': {
    key: 'offboarding_termination',
    module: 'offboarding',
    screen: (id) => `/staff/people/exits/${id}`,
  },
  'offboarding.separation': {
    key: 'offboarding_separation',
    module: 'offboarding',
    screen: (id) => `/staff/people/exits/${id}`,
  },
  'offboarding.absence_return': {
    key: 'offboarding_absence_return',
    module: 'offboarding',
    screen: (id) => `/staff/people/exits/absence/${id}`,
  },
  'offboarding.absence_pay': {
    key: 'offboarding_absence_pay',
    module: 'offboarding',
    // Decided on its case; the screen finds the case from the choice.
    screen: (id) => `/staff/people/exits/absence/pay/${id}`,
  },
  'offboarding.change': {
    key: 'offboarding_change',
    module: 'offboarding',
    screen: (id) => `/staff/people/exits/changes/${id}`,
  },
  'assets.recovery': {
    key: 'assets_recovery',
    module: 'assets',
    screen: (id) => `/staff/assets/clearance/request/${id}`,
  },
  'assets.write_off': {
    key: 'assets_write_off',
    module: 'assets',
    screen: (id) => `/staff/assets/write-offs/${id}`,
  },
  'org.position_change': {
    key: 'org_position_change',
    module: 'org',
    screen: to('/staff/organisation/changes'),
  },
  'go_live.pay_batch': {
    key: 'go_live_pay_batch',
    module: 'people',
    screen: to('/staff/settings/go-live'),
  },
  'go_live.batch': {
    key: 'go_live_batch',
    module: 'people',
    screen: to('/staff/settings/go-live'),
  },
  'org.import_batch': {
    key: 'org_import_batch',
    module: 'org',
    screen: (id) => `/staff/organisation/import/${id}`,
  },
  'compensation.structure_version': {
    key: 'compensation_structure_version',
    module: 'compensation',
    screen: to('/staff/compensation/structures'),
  },
  'compensation.grade_structure': {
    key: 'compensation_grade_structure',
    module: 'compensation',
    screen: to('/staff/compensation/policy'),
  },
  'compensation.pay_assignment': {
    key: 'compensation_pay_assignment',
    module: 'compensation',
    screen: to('/staff/compensation/assignments'),
  },
  'compensation.increment_item': {
    key: 'compensation_increment_item',
    module: 'compensation',
    screen: to('/staff/compensation/increments'),
  },
  'compensation.contribution_setting': {
    key: 'compensation_contribution_setting',
    module: 'compensation',
    screen: to('/staff/compensation/assignments'),
  },
  'compensation.allowance_exception': {
    key: 'compensation_allowance_exception',
    module: 'compensation',
    screen: to('/staff/compensation/exceptions'),
  },
  'rules.version': {
    key: 'rules_version',
    module: 'rules',
    screen: (id) => `/staff/settings/rules/versions/${id}`,
  },
  // The vault's three second-user decisions, each made on the screen that shows what is asked.
  'vault.signature_policy': {
    key: 'vault_signature_policy',
    module: 'vault',
    screen: to('/staff/vault/settings'),
  },
  'vault.hold_release': {
    key: 'vault_hold_release',
    module: 'vault',
    screen: to('/staff/vault/holds'),
  },
  'vault.export': { key: 'vault_export', module: 'vault', screen: to('/staff/vault/exports') },
  'core.company_change': {
    key: 'core_company_change',
    module: 'company',
    // The change's own page names its kind and shows what it changes, before and after.
    screen: (entityId) => `/staff/settings/company/changes/${entityId}`,
  },
  // A change to someone's access: decided by its second user on the change's own screen.
  'core.access_change': {
    key: 'access_change',
    module: 'access',
    screen: (id) => `/staff/settings/access/changes/${id}`,
  },
  // A week is decided on its own page: the grid, the attendance beside it and what a correction changes.
  'timesheets.week': {
    key: 'timesheets_week',
    module: 'timesheets',
    screen: (id) => `/staff/timesheets/review/${id}`,
  },
  // Which identity numbers a company's joining form prints in full.
  'onboarding.kit_reveal': {
    key: 'onboarding_kit_reveal',
    module: 'joining',
    screen: () => '/staff/hiring/onboarding/forms',
  },
  'templates.template_version': {
    key: 'templates_template_version',
    module: 'templates',
    screen: () => null,
  },
};

/** The entry for an entity type, or null for a type no module has added yet (shown as "a request"). */
export function kindOf(entityType: string): ApprovalKindDef | null {
  return APPROVAL_KINDS[entityType] ?? null;
}

export const kindKey = (entityType: string): string => kindOf(entityType)?.key ?? 'unknown';
export const moduleKey = (entityType: string): ModuleKey | null =>
  kindOf(entityType)?.module ?? null;
export const screenFor = (entityType: string, entityId: string): string | null =>
  kindOf(entityType)?.screen(entityId) ?? null;
export { decidesInline, isBulkSafe };

/**
 * A request's title in plain words: modules write dates as 2026-11-18; the screen shows "18 Nov", and
 * a range of one day ("2026-11-18 to 2026-11-18") as the single day.
 */
export function plainTitle(title: string, format: (isoDate: string) => string): string {
  return title
    .replace(/(\d{4}-\d{2}-\d{2}) to \1/g, '$1')
    .replace(/\d{4}-\d{2}-\d{2}/g, (date) => format(date));
}
