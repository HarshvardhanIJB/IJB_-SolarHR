/*
 * Plain constants safe to import from browser code (no database, no server modules).
 */
export const ENROLMENT_ENTITY = 'benefits.enrolment';

export const AUDIT = {
  policy: 'benefits.policy',
  enrolment: 'benefits.enrolment',
  window: 'benefits.window',
  member: 'benefits.member',
  claim: 'benefits.claim',
  endorsement: 'benefits.endorsement',
  settings: 'benefits.settings',
} as const;

export const BENEFIT_KINDS = ['health', 'accident', 'term'] as const;
export type BenefitKind = (typeof BENEFIT_KINDS)[number];

export const MEMBER_CLASSES = ['self', 'spouse', 'child', 'parent'] as const;
export type MemberClass = (typeof MEMBER_CLASSES)[number];
export const DEPENDANT_CLASSES = ['spouse', 'child', 'parent'] as const;
export type DependantClass = (typeof DEPENDANT_CLASSES)[number];

export const EMPLOYMENT_TYPES = [
  'permanent',
  'fixed_term',
  'probation',
  'intern',
  'consultant',
] as const;

export const DEDUCTION_STARTS = ['cover_month', 'approval_month'] as const;
export type DeductionStart = (typeof DEDUCTION_STARTS)[number];
export const PART_MONTHS = ['full_month', 'daily', 'first_day'] as const;
export type PartMonth = (typeof PART_MONTHS)[number];
export const UNPAID_LEAVE_RULES = ['deduct', 'pro_rata', 'waive_if_unpaid'] as const;
export type UnpaidLeaveRule = (typeof UNPAID_LEAVE_RULES)[number];
export const EXIT_COVER_RULES = ['exit_date', 'month_end'] as const;
export type ExitCoverRule = (typeof EXIT_COVER_RULES)[number];

export const HOLD_REASONS = ['esi_unknown', 'esi_check_failed'] as const;
export type HoldReason = (typeof HOLD_REASONS)[number];

export type EsiAnswer = 'covered' | 'not_covered' | 'unknown';
/** What asking payroll can come to: an answer, or `failed` when it could not be asked at all. */
export type EsiCheck = EsiAnswer | 'failed';

export const WINDOW_REASONS = ['joining', 'renewal', 'life_event', 'hr'] as const;
export type WindowReason = (typeof WINDOW_REASONS)[number];
export const LIFE_EVENTS = ['marriage', 'birth', 'death', 'divorce'] as const;
export type LifeEvent = (typeof LIFE_EVENTS)[number];

export const ENROLMENT_STATUSES = [
  'pending',
  'sent_back',
  'approved',
  'rejected',
  'withdrawn',
] as const;
export type EnrolmentStatus = (typeof ENROLMENT_STATUSES)[number];

export const CLAIM_MODES = ['cashless', 'reimbursement'] as const;
export type ClaimMode = (typeof CLAIM_MODES)[number];
export const CLAIM_STATUSES = [
  'intimated',
  'submitted',
  'query',
  'approved',
  'settled',
  'rejected',
  'withdrawn',
] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/** The statuses a claim can move to from each status. A status only: no adjudication. */
export const CLAIM_NEXT: Record<ClaimStatus, readonly ClaimStatus[]> = {
  intimated: ['submitted', 'withdrawn', 'rejected'],
  submitted: ['query', 'approved', 'rejected', 'withdrawn'],
  query: ['submitted', 'approved', 'rejected', 'withdrawn'],
  approved: ['settled', 'query', 'rejected'],
  settled: [],
  rejected: ['submitted'],
  withdrawn: [],
};

/** The payroll input source this module registers, and the type its lines carry in the priority list. */
export const PAYROLL_SOURCE_KEY = 'benefits';
export const PAYROLL_SOURCE_LABEL = 'Insurance';
export const DEDUCTION_TYPE = 'insurance';

export const DOCUMENT_TYPES = { proof: 'benefit_proof', card: 'benefit_card' } as const;
export const PROOF_OWNER = 'benefits.proof';
export const CARD_OWNER = 'benefits.card';

/** Days each window stays open until the organisation chooses otherwise (benefit_settings). */
export const DEFAULT_WINDOW_DAYS = { join: 30, renewal: 30, event: 30 } as const;
