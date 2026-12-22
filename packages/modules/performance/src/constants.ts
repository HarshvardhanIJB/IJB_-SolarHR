/*
 * Plain constants safe to import from browser code (no database, no server modules).
 */
export const GOAL_LEVELS = ['company', 'department', 'individual'] as const;
export type GoalLevel = (typeof GOAL_LEVELS)[number];
export const GOAL_STATUSES = ['active', 'achieved', 'dropped'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];
export const GOAL_UNITS = ['percent', 'count', 'amount'] as const;
export type GoalUnit = (typeof GOAL_UNITS)[number];
export const GOAL_CONFIDENCE = ['on_track', 'at_risk', 'off_track'] as const;
export type GoalConfidence = (typeof GOAL_CONFIDENCE)[number];

export const CYCLE_STATUSES = ['draft', 'open', 'calibration', 'released', 'closed'] as const;
export type CycleStatus = (typeof CYCLE_STATUSES)[number];
/** The stages of a cycle by date, in order. */
export const CYCLE_STAGES = ['self', 'peer', 'manager', 'calibration', 'release'] as const;
export type CycleStage = (typeof CYCLE_STAGES)[number];

export const INPUT_KINDS = ['self', 'manager', 'peer'] as const;
export type InputKind = (typeof INPUT_KINDS)[number];
export const FEEDBACK_KINDS = ['praise', 'suggestion'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const NOTE_KINDS = ['shared', 'private'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

/** A group smaller than this is never shown by name (or counted) to anyone but HR. */
export const MIN_GROUP_SIZE = 5;

/** Approval entity type of a change to a goal after its cycle's lock date. */
export const GOAL_CHANGE_ENTITY = 'performance.goal_change';

export const AUDIT = {
  goal: 'performance.goal',
  checkin: 'performance.goal_checkin',
  goalChange: 'performance.goal_change',
  cycle: 'performance.cycle',
  template: 'performance.template',
  review: 'performance.review',
  input: 'performance.review_input',
  peer: 'performance.peer_nomination',
  calibration: 'performance.calibration',
  amendment: 'performance.amendment',
  feedback: 'performance.feedback',
  oneOnOne: 'performance.one_on_one',
} as const;

/** Where the screens live. */
export const PATHS = {
  goals: '/staff/performance/goals',
  team: '/staff/performance/team',
  myReview: '/staff/performance/reviews/mine',
  cycles: '/staff/performance/cycles',
  calibration: '/staff/performance/calibration',
} as const;
