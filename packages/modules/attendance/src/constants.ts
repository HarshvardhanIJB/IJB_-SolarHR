/*
 * Plain constants safe to import from browser code (no database, no server modules).
 */
export const POLICY_PACK = 'attendance_policy';
/** Late arrivals and the correction window, by grade and location. */
export const LATE_PACK = 'attendance_late_policy';
/** Lookup dimension holding the work location's code; `*` stands for any grade or location. */
export const LOCATION_DIMENSION = 'location';
export const ANY = '*';
export const COUNTRY = 'IN';
/** Lookup dimension holding the grade code (a `grades.code`). */
export const GRADE_DIMENSION = 'grade';

/** Approval entity types. */
export const REGULARISATION_ENTITY = 'attendance.regularisation';
export const HOLIDAY_WORK_ENTITY = 'attendance.holiday_work';

/** Audit entity types. */
export const AUDIT = {
  punch: 'attendance.punch',
  record: 'attendance.record',
  shift: 'attendance.shift',
  pattern: 'attendance.week_pattern',
  roster: 'attendance.roster',
  location: 'attendance.location',
  regularisation: 'attendance.regularisation',
  claim: 'attendance.holiday_work',
  selfie: 'attendance.selfie',
  codeSet: 'attendance.code_set',
  late: 'attendance.late_deduction',
} as const;

export const SELFIE_DOCUMENT_TYPE = 'attendance_selfie';
export const SELFIE_OWNER_TYPE = 'attendance.punch';
export const SELFIE_CONSENT_PURPOSE = 'attendance_selfie';

export type SelfieMode = 'off' | 'optional' | 'required';
export type LocationMode = 'off' | 'flag' | 'refuse';
export type HolidayWorkOutcome = 'comp_off' | 'extra_pay' | 'none';

export const SELFIE_MODES: readonly SelfieMode[] = ['off', 'optional', 'required'];
export const LOCATION_MODES: readonly LocationMode[] = ['off', 'flag', 'refuse'];
export const HOLIDAY_WORK_OUTCOMES: readonly HolidayWorkOutcome[] = [
  'comp_off',
  'extra_pay',
  'none',
];

export const PRESENCE_KINDS = ['office', 'wfh', 'on_duty'] as const;
export type PresenceKind = (typeof PRESENCE_KINDS)[number];
export const REGULARISATION_KINDS = ['missed_punch', 'wrong_time', 'wfh', 'on_duty'] as const;
export type RegularisationKind = (typeof REGULARISATION_KINDS)[number];

export const ROSTER_TARGETS = ['person', 'team', 'location', 'grade', 'default'] as const;
export type RosterTarget = (typeof ROSTER_TARGETS)[number];

/** Longest range the calendars and exports read in one call (days). */
export const MAX_RANGE_DAYS = 62;
