/*
 * "What needs you today": the rows of the home screen, their order, their groups and what counts as
 * urgent. Pure: no database, no clock. The services build the rows from the other modules' reads;
 * the screen turns `kind` (and `entityType` for approvals) into words and the row's `href` into a link.
 *
 * Urgent means a date the data itself names has passed (a task's due date, a step's SLA time, a
 * probation end): no threshold lives here. Everything else keeps the order below.
 */

export const NEED_KINDS = [
  'approvals',
  'sent_back',
  'payroll_stage',
  'filings_due',
  'verification',
  'joining_task',
  'acknowledgement',
  'onboarding',
  'probation',
  'expense_verify',
  'expense_pay',
  'asset_acknowledgement',
  'move_letter',
  'asset_report',
  'settlement_prepare',
  'settlement_pay',
  'settlement_late',
  'no_administrator',
  'exit_access',
  'exit_set_aside',
  'exit_set_aside_ended',
  'exit_notice_missing',
  'exit_proposal',
  'exit_clearance',
  'exit_settlement_waiting',
  'exit_letter',
  'exit_interview',
  'review_self',
  'review_peer',
  'review_manager',
  'review_peers_approve',
  'review_calibration',
  'review_release',
  'review_acknowledge',
  'goal_overdue',
  'help_waiting',
  'help_breaching',
  'help_unassigned',
  'confidential_late',
  'learning_due',
  'learning_certificate',
  'learning_team',
  'learning_confirm',
] as const;
export type NeedKind = (typeof NEED_KINDS)[number];

export interface NeedRow {
  /** Stable key: kind plus what it is about (an entity type, a task id). */
  id: string;
  kind: NeedKind;
  /** How many things the row stands for (at least 1). */
  count: number;
  /** Where it is done. */
  href: string;
  /** For approvals: the approval entity type, so the screen can say "leave requests". */
  entityType?: string | undefined;
  /** The most useful date: the earliest due date, SLA time or submission, as an ISO date or instant. */
  dueOn?: string | null | undefined;
  /** The data says the date has passed (decided by the service against the organisation's date). */
  overdue?: boolean | undefined;
  /** Short plain words the row shows after its title (a task title, a person's name): never an id. */
  detail?: string | null | undefined;
  /** Small fixed values the words need (for a payroll stage: which action). */
  params?: Record<string, string> | undefined;
}

export type NeedGroup = 'now' | 'today';

/** An overdue row is urgent; so is anything somebody sent back to the person. */
export function isUrgent(row: NeedRow): boolean {
  return row.overdue === true || row.kind === 'sent_back';
}

const rank = (kind: NeedKind): number => NEED_KINDS.indexOf(kind);

/** Urgent first, then by kind, then by the nearest date, then by name so the order never jumps. */
export function orderNeeds(rows: readonly NeedRow[]): NeedRow[] {
  return [...rows].sort((a, b) => {
    const urgent = Number(isUrgent(b)) - Number(isUrgent(a));
    if (urgent !== 0) return urgent;
    const kind = rank(a.kind) - rank(b.kind);
    if (kind !== 0) return kind;
    if (a.dueOn && b.dueOn && a.dueOn !== b.dueOn) return a.dueOn < b.dueOn ? -1 : 1;
    if (a.dueOn && !b.dueOn) return -1;
    if (!a.dueOn && b.dueOn) return 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export interface NeedGroups {
  now: NeedRow[];
  today: NeedRow[];
  /** Total things to do across all rows. */
  total: number;
}

export function groupNeeds(rows: readonly NeedRow[]): NeedGroups {
  const ordered = orderNeeds(rows.filter((row) => row.count > 0));
  return {
    now: ordered.filter(isUrgent),
    today: ordered.filter((row) => !isUrgent(row)),
    total: ordered.reduce((sum, row) => sum + row.count, 0),
  };
}

/** True when a date (ISO date or instant) is before the organisation's date. */
export function isPast(date: string | null | undefined, today: string): boolean {
  return Boolean(date) && date!.slice(0, 10) < today;
}
