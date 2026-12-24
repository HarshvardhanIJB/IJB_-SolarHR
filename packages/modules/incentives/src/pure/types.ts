import type { Rounding } from './money';

export const KINDS = ['target', 'slab', 'deal', 'milestone', 'referral', 'retention'] as const;
export type Kind = (typeof KINDS)[number];

export const CYCLE_UNITS = ['weekly', 'biweekly', 'monthly'] as const;
export type CycleUnit = (typeof CYCLE_UNITS)[number];

export interface Eligibility {
  departments: string[];
  grades: string[];
  designations: string[];
  /** Employee codes of people named for the scheme, eligible whatever their seat. */
  people: string[];
}

export interface TargetTerms {
  baseAmountPaise: bigint;
  /** Target in thousandths; 0 means each person's target comes from an input. */
  targetMilli: bigint;
  /** Attainment (basis points, at most, inclusive) to payout (basis points of the base amount); the last row has no bound. */
  thresholds: { upToBps: bigint | null; payoutBps: bigint }[];
}

export interface SlabTerms {
  mode: 'all_units' | 'within_slab';
  /** Units (thousandths, at most, inclusive) and the paise per unit in the slab. */
  rows: { upToMilli: bigint | null; ratePaise: bigint }[];
}

export interface DealTerms {
  basis: 'fixed' | 'share_of_value';
  amountPaise: bigint;
  shareBps: bigint;
}

export interface MilestoneTerms {
  amountPaise: bigint;
  roleShares: { role: string; bps: number }[];
}

export interface ReferralTerms {
  amountPaise: bigint;
  /** Days the referred joiner must complete (whole days). */
  days: bigint;
}

export interface RetentionTerms {
  amountPaise: bigint;
  /** The person must be employed (and eligible) on this date. */
  until: string;
  /** Leaving within this many days of `until` brings the amount back. */
  clawbackDays: number;
}

/** What a scheme version says, read out of its rule pack; plain data, no database. */
export interface SchemeTerms {
  kind: Kind;
  measureKey: string;
  eligibility: Eligibility;
  noticeEligible: boolean;
  rounding: Rounding;
  capPerCyclePaise: bigint;
  capPerYearPaise: bigint;
  capYear: 'fy' | 'calendar';
  personPart: 'by_day' | 'cutoff';
  cutoffDay: number;
  shortCycle: 'prorate' | 'full';
  payComponent: string;
  cycleUnit: CycleUnit;
  cycleAnchor: string;
  target?: TargetTerms;
  slab?: SlabTerms;
  deal?: DealTerms;
  milestone?: MilestoneTerms;
  referral?: ReferralTerms;
  retention?: RetentionTerms;
}

export interface Cycle {
  from: string;
  to: string;
  days: number;
  /** The length the cycle would have had, whole (a cycle cut short by a new rule version is shorter). */
  naturalDays: number;
}

export interface SeatSegment {
  from: string;
  to: string;
  department: string;
  grade: string;
  designation: string;
}

export interface PersonFacts {
  personId: string;
  employeeCode: string;
  /** Days the person held a seat; a gap is a day not employed. */
  segments: SeatSegment[];
  /** First day of notice (an approved exit), or null. */
  noticeFrom: string | null;
  /** Department code on the last day employed inside the cycle: where team inputs come from. */
  team: string;
  /** Already earned from this scheme in the cap year before this cycle. */
  earnedThisYearPaise: bigint;
}

export interface InputFact {
  id: string;
  measureKey: string;
  personId: string | null;
  /** Department code when the input is for a team. */
  team: string | null;
  ref: string;
  occurredOn: string;
  periodFrom: string;
  periodTo: string;
  valueMilli: bigint;
  /** Deal: person and basis points (total 10 000). Milestone: person and role. */
  shares: { personId: string; bps?: number; role?: string }[];
  late: boolean;
}

export interface Step {
  code: string;
  params: Record<string, string>;
}

export interface PersonResult {
  personId: string;
  /** What the person is paid for this cycle, after caps. */
  amountPaise: bigint;
  /** Before the person's part of the cycle and caps. */
  rawPaise: bigint;
  steps: Step[];
}

export interface CycleInput {
  terms: SchemeTerms;
  cycle: Cycle;
  people: PersonFacts[];
  inputs: InputFact[];
}

export interface CycleResult {
  people: PersonResult[];
}
