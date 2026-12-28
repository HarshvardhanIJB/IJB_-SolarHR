/*
 * Which kinds of approval may be decided in the inbox, and which in bulk. Both lists are short and
 * explicit on purpose: a kind is not on a list until someone decided it is safe.
 *
 * Decided in the inbox ("inline"): the engine's own data (what is asked, by whom, the trail) is
 * enough to decide, and the module has no check of its own that the generic decision would skip.
 * Everything else is decided on the module's own screen (an offer, a payroll run, pay, a rule
 * change, an identifier or bank change): the inbox shows it and opens that screen, because the
 * module's screen makes the checks and shows the figures the decision needs.
 *
 * Bulk: routine requests with no effect on pay and nothing the approver would want to read first.
 * A leave request or a cancellation can be undone by the person asking again or cancelling; a
 * regularisation corrects a day's record and the manager knows the team. Anything that moves money
 * or pay (overtime, holiday work, payroll, compensation, offers), changes who someone is (identifier
 * and bank changes, the organisation) or sets rules is never in bulk: it is opened first.
 */

export const INLINE_DECISION_TYPES: readonly string[] = [
  'leave.request',
  'leave.cancellation',
  'leave.adjustment',
  'attendance.regularisation',
  'attendance.holiday_work',
  'attendance.duty_request',
  'people.overtime_class',
  'org.position_change',
];

export const BULK_SAFE_TYPES: readonly string[] = [
  'leave.request',
  'leave.cancellation',
  'attendance.regularisation',
];

export const decidesInline = (entityType: string): boolean =>
  INLINE_DECISION_TYPES.includes(entityType);

export const isBulkSafe = (entityType: string): boolean => BULK_SAFE_TYPES.includes(entityType);
