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
export const DUTY_REQUEST_ENTITY = 'attendance.duty_request';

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
  duty: 'attendance.duty_request',
  restDay: 'attendance.rest_day',
  selfie: 'attendance.selfie',
  codeSet: 'attendance.code_set',
  late: 'attendance.late_deduction',
  checkIn: 'attendance.check_in',
  locationView: 'attendance.location_view',
  locationSettings: 'attendance.location_settings',
  locationNotice: 'attendance.location_notice',
  locationSweep: 'attendance.location_sweep',
} as const;

/*
 * The wording of the location notice is default wording invented for the demo: a company's lawyer
 * is to replace it (messages `attendance.locationNotice`). Raise this whenever that wording changes,
 * so that everyone is asked again; a test pins the text to the version.
 */
export const LOCATION_NOTICE_VERSION = 'v1';

export const CHECK_IN_PHOTO_DOCUMENT_TYPE = 'attendance_checkin_photo';
export const CHECK_IN_OWNER_TYPE = 'attendance.check_in';
/*
 * The read permission of the check-in photo document type. It is deliberately no permission key, so
 * no role holds it: core's document lists and downloads never offer the photo, and the only way to
 * it is `viewCheckInPhoto`, which checks the location permission and writes the location audit.
 */
export const CHECK_IN_PHOTO_SEALED = 'sealed.checkin_photo';
/** The same for punch selfies: only `viewSelfie` opens one. */
export const SELFIE_SEALED = 'sealed.punch_selfie';
/** Approval entity: a shorter retention period, which a second person approves. */
export const LOCATION_RETENTION_ENTITY = 'attendance.location_retention';
export const CHECK_IN_PLACE_MAX = 120;
export const CHECK_IN_NOTE_MAX = 500;
export const MAX_LOCATION_RETENTION_DAYS = 3650;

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
