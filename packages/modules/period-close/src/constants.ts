/*
 * Plain constants safe to import from browser code.
 */
export const OVERTIME_PACK = 'overtime_policy';
export const COUNTRY = 'IN';
/** Lookup dimension holding the grade code (a `grades.code`). */
export const GRADE_DIMENSION = 'grade';

/** Approval entity types. */
export const CLOSE_ENTITY = 'period_close.close';
export const REOPEN_ENTITY = 'period_close.reopen';
export const OVERTIME_ENTITY = 'period_close.overtime';
export const ADJUSTMENT_ENTITY = 'period_close.adjustment';

/** Audit entity types. */
export const AUDIT = {
  settings: 'period_close.settings',
  period: 'period_close.period',
  signoff: 'period_close.signoff',
  sendBack: 'period_close.send_back',
  overtime: 'period_close.overtime',
  register: 'period_close.register',
  adjustment: 'period_close.adjustment',
  request: 'period_close.request',
  snapshot: 'period_close.snapshot',
  reminder: 'period_close.reminder',
} as const;

/** Notification event keys. */
export const EVENTS = {
  sentBack: 'period_close.sent_back',
  reminder: 'period_close.reminder',
  stale: 'period_close.stale',
} as const;

/** Longest range of days read in one call. */
export const MAX_PERIOD_DAYS = 92;
