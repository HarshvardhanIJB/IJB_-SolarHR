export const WEEK_ENTITY = 'timesheets.week';

export const AUDIT = {
  week: 'timesheets.week',
  version: 'timesheets.week_version',
  settings: 'timesheets.settings',
  project: 'timesheets.project',
  reminder: 'timesheets.reminder',
} as const;

/** What a new organisation starts with (applied as reference data); every value is editable. */
export const DEFAULT_SETTINGS = {
  weekStartDay: 1,
  maxDayMinutes: 16 * 60,
  toleranceMinutes: 60,
  remindAfterDays: 1,
  remindApproverAfterDays: 2,
} as const;

/** The longest stretch a report or an export reads at once. */
export const MAX_REPORT_DAYS = 186;
