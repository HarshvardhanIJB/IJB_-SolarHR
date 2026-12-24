import { isPast, orderNeeds, type NeedRow } from './needs';

/*
 * How the other modules' reads become rows of "what needs you today". Each mapper takes the plain
 * facts the read returns (no database), so what appears for whom is tested exactly; who may read is
 * decided by the module's own read before the mapper sees anything.
 */

export const TASK_ROWS = 5;

export interface TaskFact {
  id: string;
  status: string;
  dueDate: string;
  overdue: boolean;
  title: string;
}

/** The joiner's own first-day tasks (welcome page) and the tasks the person owns for other joiners. */
export function taskRows(
  own: readonly TaskFact[],
  owned: readonly (TaskFact & { joinerName: string })[],
  today: string,
): NeedRow[] {
  const rows: NeedRow[] = [
    ...own
      .filter((task) => task.status === 'open')
      .map((task) => ({
        id: `joining_task:${task.id}`,
        kind: 'joining_task' as const,
        count: 1,
        href: '/staff/welcome',
        dueOn: task.dueDate,
        overdue: task.overdue,
        detail: task.title,
      })),
    ...owned
      .filter((task) => task.status === 'open')
      .map((task) => ({
        id: `joining_task:${task.id}`,
        kind: 'joining_task' as const,
        count: 1,
        href: '/staff/joining/tasks',
        dueOn: task.dueDate,
        overdue: task.overdue || isPast(task.dueDate, today),
        detail: `${task.joinerName}: ${task.title}`,
      })),
  ];
  return orderNeeds(rows).slice(0, TASK_ROWS);
}

export interface PolicyFact {
  status: string;
  dueDate: string | null;
  overdue: boolean;
  policyTitle: string;
}

/** One row for the policies still to acknowledge (the person's own, by the joining module's read). */
export function acknowledgementRows(policies: readonly PolicyFact[], today: string): NeedRow[] {
  const open = policies.filter((p) => p.status !== 'signed');
  if (open.length === 0) return [];
  const due = open
    .map((p) => p.dueDate)
    .filter((d): d is string => d !== null)
    .sort()[0];
  return [
    {
      id: 'acknowledgement:policies',
      kind: 'acknowledgement',
      count: open.length,
      href: '/staff/company',
      dueOn: due ?? null,
      overdue: open.some((p) => p.overdue) || isPast(due, today),
      detail: open.length === 1 ? open[0]!.policyTitle : null,
    },
  ];
}

/** One row for the new-joiner files waiting on HR (the onboarding desk's own queue). */
export function onboardingRows(cases: readonly { overdue: boolean }[]): NeedRow[] {
  if (cases.length === 0) return [];
  return [
    {
      id: 'onboarding:desk',
      kind: 'onboarding',
      count: cases.length,
      href: '/staff/hiring/onboarding',
      overdue: cases.some((c) => c.overdue),
    },
  ];
}

export interface RunFact {
  id: string;
  status: string;
  payDate: string;
  groupName: string;
  actorIds: {
    preparedBy: string | null;
    verifiedBy: string | null;
    approvedBy: string | null;
    lockedBy: string | null;
  };
}

/**
 * Payroll stages that are not approvals: an approved run waits for someone to lock it, a locked one for
 * someone to record the payment. Verify and approve arrive as approvals in the inbox already. `may`
 * says what the person holds; `refuse` is the payroll module's own rule on who may act (never the
 * person who acted just before).
 */
export function payrollRows(
  runs: readonly RunFact[],
  me: string,
  may: { lock: boolean; pay: boolean },
  refuse: (action: 'lock' | 'pay', actor: string, who: RunFact['actorIds']) => unknown,
): NeedRow[] {
  const rows: NeedRow[] = [];
  for (const run of runs) {
    const action =
      run.status === 'approved' && may.lock
        ? 'lock'
        : run.status === 'locked' && may.pay
          ? 'pay'
          : null;
    if (!action) continue;
    if (refuse(action, me, run.actorIds) !== null) continue;
    rows.push({
      id: `payroll_stage:${run.id}:${action}`,
      kind: 'payroll_stage',
      count: 1,
      href: `/staff/payroll/runs/${run.id}`,
      dueOn: run.payDate,
      detail: run.groupName,
      params: { action },
    });
  }
  return rows;
}

export interface FilingFact {
  id: string;
  dueDate: string;
  overdue: boolean;
}

/**
 * One row for the statutory filings the person owns that are due soon or overdue (the compliance
 * calendar's own status decides which; nothing is counted here). The date is the earliest due date;
 * the row is urgent when any of them is overdue.
 */
export function filingRows(filings: readonly FilingFact[]): NeedRow[] {
  if (filings.length === 0) return [];
  const due = filings.map((f) => f.dueDate).sort()[0]!;
  return [
    {
      id: 'filings_due:mine',
      kind: 'filings_due',
      count: filings.length,
      href: '/staff/compliance',
      dueOn: due,
      overdue: filings.some((f) => f.overdue),
    },
  ];
}

export interface PeriodFact {
  id: string;
  from: string;
  to: string;
  cutOffDate: string;
  status: string;
}

/**
 * Attendance verification, the two things with a deadline that only a manager or HR can do. A manager
 * gets one row while their own level has people left to confirm and they may confirm now (the period
 * has ended, nothing below them holds them up); the due date is the period's cut-off. An HR person
 * with the right to close gets one row per period that is ready to close.
 */
export function verificationRows(
  input: {
    team: {
      period: PeriodFact;
      group: { unconfirmed: number; stale: number; total: number } | null;
      /** Why the person cannot confirm yet (period not over, people below not done...), or null. */
      blocked: string | null;
    } | null;
    readyToClose: readonly PeriodFact[];
  },
  today: string,
): NeedRow[] {
  const rows: NeedRow[] = [];
  const t = input.team;
  if (
    t &&
    t.group &&
    t.group.total > 0 &&
    t.group.unconfirmed + t.group.stale > 0 &&
    t.blocked === null &&
    t.period.status !== 'closed'
  ) {
    rows.push({
      id: `verification:${t.period.id}`,
      kind: 'verification',
      count: t.group.unconfirmed + t.group.stale,
      href: '/staff/attendance/verification',
      dueOn: t.period.cutOffDate,
      overdue: isPast(t.period.cutOffDate, today),
      params: { work: 'verify', from: t.period.from, to: t.period.to },
    });
  }
  for (const period of input.readyToClose) {
    rows.push({
      id: `verification:close:${period.id}`,
      kind: 'verification',
      count: 1,
      href: `/staff/attendance/periods/${period.id}/close`,
      dueOn: period.cutOffDate,
      overdue: isPast(period.cutOffDate, today),
      params: { work: 'close', from: period.from, to: period.to },
    });
  }
  return rows;
}

export interface ProbationFact {
  endDate: string;
  /** A review recorded and waiting for a decision. */
  review: unknown | null;
}

/** Whole days from one date to the other (YYYY-MM-DD), negative when `to` is earlier. */
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Probation work waiting on this person, one row per kind: a review due from the manager (the
 * probation is ending, due or over and no review is recorded) and a decision due from whoever may
 * decide (a review is waiting). Count and the earliest end date; overdue when one has passed.
 */
export function probationRows(
  items: readonly ProbationFact[],
  may: { review: boolean; decide: boolean },
  today: string,
  dueSoonDays: number,
): NeedRow[] {
  // Ending soon, due or over, on the page's day (not the tracker's own state, which follows the server's).
  const open = items.filter((i) => daysBetween(today, i.endDate) <= dueSoonDays);
  const row = (work: 'review' | 'decision', list: readonly ProbationFact[]): NeedRow[] => {
    if (list.length === 0) return [];
    const earliest = [...list].map((i) => i.endDate).sort()[0]!;
    return [
      {
        id: `probation:${work}`,
        kind: 'probation',
        count: list.length,
        href: '/staff/people/probation',
        dueOn: earliest,
        overdue: isPast(earliest, today),
        params: { work },
      },
    ];
  };
  return [
    ...(may.review
      ? row(
          'review',
          open.filter((i) => i.review === null),
        )
      : []),
    ...(may.decide
      ? row(
          'decision',
          open.filter((i) => i.review !== null),
        )
      : []),
  ];
}

export interface ExpenseWorkFact {
  verify: { count: number; oldest: string | null } | null;
  pay: { count: number; oldest: string | null } | null;
}

/**
 * Expense claims waiting for this person: bills to check (the desk) and approved claims to pay. One
 * row each, the count and the oldest submission date; the module's own read has already left out
 * their own claims and the ones they approved.
 */
export function expenseRows(work: ExpenseWorkFact): NeedRow[] {
  const rows: NeedRow[] = [];
  if (work.verify && work.verify.count > 0) {
    rows.push({
      id: 'expense_verify:desk',
      kind: 'expense_verify',
      count: work.verify.count,
      href: '/staff/expenses/verify',
      dueOn: work.verify.oldest,
    });
  }
  if (work.pay && work.pay.count > 0) {
    rows.push({
      id: 'expense_pay:payments',
      kind: 'expense_pay',
      count: work.pay.count,
      href: '/staff/expenses/payments',
      dueOn: work.pay.oldest,
    });
  }
  return rows;
}

export interface SettlementWorkFact {
  prepare: { count: number; earliestDue: string | null; overdue: boolean } | null;
  pay: { count: number; earliestDue: string | null; overdue: boolean } | null;
  late: { count: number } | null;
}

/**
 * Final settlements waiting for this person: drafts to prepare (never their own) and approved ones
 * to pay with the payroll run, and those an asset recovery approved since is not in. One row each, the count and the nearest pay-by date; overdue when
 * any is past its statutory deadline. Verification and approval arrive as approvals.
 */
export function settlementRows(work: SettlementWorkFact): NeedRow[] {
  const rows: NeedRow[] = [];
  if (work.prepare && work.prepare.count > 0)
    rows.push({
      id: 'settlement_prepare:desk',
      kind: 'settlement_prepare',
      count: work.prepare.count,
      href: '/staff/payroll/settlements',
      dueOn: work.prepare.earliestDue,
      overdue: work.prepare.overdue,
    });
  if (work.pay && work.pay.count > 0)
    rows.push({
      id: 'settlement_pay:payroll',
      kind: 'settlement_pay',
      count: work.pay.count,
      href: '/staff/payroll/settlements',
      dueOn: work.pay.earliestDue,
      overdue: work.pay.overdue,
    });
  if (work.late && work.late.count > 0)
    rows.push({
      id: 'settlement_late:desk',
      kind: 'settlement_late',
      count: work.late.count,
      href: '/staff/payroll/settlements',
    });
  return rows;
}

export interface ExitWorkFact {
  proposals: number;
  clearance: number;
  waitingOnClearance: number;
  letters: number;
  interview: { caseId: string } | null;
  /** Exits whose account change could not be made. */
  access: number;
  /** The only administrator has died. */
  noAdministrator: number;
  /** Grades with no notice period. */
  noticeMissing: number;
  /** Set-aside requests: the resignation stands, or no longer does. */
  setAside: number;
  setAsideEnded: number;
}

/**
 * Exits waiting on this person (WP-54): contract ends and retirements proposed to HR, clearance
 * items their department signs off, settlements waiting on clearance, letters to sign, account
 * changes that did not go through, and their own exit interview. Deciding an exit arrives as an
 * approval.
 */
export function exitRows(work: ExitWorkFact): NeedRow[] {
  const rows: NeedRow[] = [];
  const add = (kind: NeedRow['kind'], count: number, href: string) => {
    if (count > 0) rows.push({ id: `${kind}:desk`, kind, count, href });
  };
  if (work.noAdministrator > 0)
    rows.push({
      id: 'no_administrator:org',
      kind: 'no_administrator',
      count: work.noAdministrator,
      href: '/staff/people',
      overdue: true,
    });
  add('exit_access', work.access, '/staff/people/exits');
  const urgent = (kind: NeedRow['kind'], count: number) => {
    if (count > 0)
      rows.push({
        id: `${kind}:desk`,
        kind,
        count,
        href: '/staff/people/exits',
        overdue: true,
      });
  };
  urgent('exit_set_aside', work.setAside);
  urgent('exit_set_aside_ended', work.setAsideEnded);
  add('exit_notice_missing', work.noticeMissing, '/staff/settings/grades');
  add('exit_proposal', work.proposals, '/staff/people/exits');
  add('exit_clearance', work.clearance, '/staff/people/exits/clearance');
  add('exit_settlement_waiting', work.waitingOnClearance, '/staff/people/exits');
  add('exit_letter', work.letters, '/staff/people/exits');
  if (work.interview)
    rows.push({
      id: 'exit_interview:mine',
      kind: 'exit_interview',
      count: 1,
      href: '/staff/me/exit',
    });
  return rows;
}

export interface PerformanceWorkFact {
  selfReview: { cycleName: string; dueOn: string; overdue: boolean } | null;
  peerFeedback: { count: number; dueOn: string | null; overdue: boolean } | null;
  managerReviews: { count: number; dueOn: string | null; overdue: boolean } | null;
  peersToApprove: { count: number } | null;
  calibration: { cycleName: string } | null;
  release: { cycleName: string } | null;
  acknowledge: { cycleName: string } | null;
  goalsOverdue: { count: number; oldest: string | null } | null;
}

/**
 * Goals and reviews waiting for this person: their own self review, peer feedback asked of them,
 * the manager reviews and peers they have to decide, HR's calibration and release, their released
 * review to acknowledge, and goals of their own past their due date. Overdue comes from the module's
 * own dates; nothing here has a threshold.
 */
export function performanceRows(work: PerformanceWorkFact): NeedRow[] {
  const rows: NeedRow[] = [];
  if (work.selfReview)
    rows.push({
      id: 'review_self:mine',
      kind: 'review_self',
      count: 1,
      href: '/staff/performance/reviews/mine',
      dueOn: work.selfReview.dueOn,
      overdue: work.selfReview.overdue,
      detail: work.selfReview.cycleName,
    });
  if (work.peerFeedback && work.peerFeedback.count > 0)
    rows.push({
      id: 'review_peer:asked',
      kind: 'review_peer',
      count: work.peerFeedback.count,
      href: '/staff/performance/reviews/peers',
      dueOn: work.peerFeedback.dueOn,
      overdue: work.peerFeedback.overdue,
    });
  if (work.managerReviews && work.managerReviews.count > 0)
    rows.push({
      id: 'review_manager:team',
      kind: 'review_manager',
      count: work.managerReviews.count,
      href: '/staff/performance/team',
      dueOn: work.managerReviews.dueOn,
      overdue: work.managerReviews.overdue,
    });
  if (work.peersToApprove && work.peersToApprove.count > 0)
    rows.push({
      id: 'review_peers_approve:team',
      kind: 'review_peers_approve',
      count: work.peersToApprove.count,
      href: '/staff/performance/team',
    });
  if (work.calibration)
    rows.push({
      id: 'review_calibration:cycle',
      kind: 'review_calibration',
      count: 1,
      href: '/staff/performance/calibration',
      detail: work.calibration.cycleName,
    });
  if (work.release)
    rows.push({
      id: 'review_release:cycle',
      kind: 'review_release',
      count: 1,
      href: '/staff/performance/cycles',
      detail: work.release.cycleName,
    });
  if (work.acknowledge)
    rows.push({
      id: 'review_acknowledge:mine',
      kind: 'review_acknowledge',
      count: 1,
      href: '/staff/performance/reviews/mine',
      detail: work.acknowledge.cycleName,
    });
  if (work.goalsOverdue && work.goalsOverdue.count > 0)
    rows.push({
      id: 'goal_overdue:mine',
      kind: 'goal_overdue',
      count: work.goalsOverdue.count,
      href: '/staff/performance/goals',
      dueOn: work.goalsOverdue.oldest,
      overdue: true,
    });
  return rows;
}

/** What the help desk and the confidential area ask of a person (the module's own read of the two). */
export interface HelpdeskWorkFact {
  /** Their own help cases waiting for their answer. */
  waitingOnMe: number;
  /** The desk's open, unassigned and breaching cases (null for someone who does not work the queue). */
  desk: { open: number; mine: number; unassigned: number; breaching: number } | null;
  /** Matters of the committee they sit on, and how many are past a time limit (null when they sit on none). */
  confidential: { matters: number; late: number } | null;
}

/**
 * Rows for the help desk and the committee. The confidential row says only that something is late in
 * a matter the person may read (the database decides who that is): no count of matters, no name.
 */
export function helpdeskRows(work: HelpdeskWorkFact): NeedRow[] {
  const rows: NeedRow[] = [];
  if (work.waitingOnMe > 0)
    rows.push({
      id: 'help_waiting:mine',
      kind: 'help_waiting',
      count: work.waitingOnMe,
      href: '/staff/help',
    });
  if (work.desk && work.desk.breaching > 0)
    rows.push({
      id: 'help_breaching:desk',
      kind: 'help_breaching',
      count: work.desk.breaching,
      href: '/staff/help/queue?filter=breaching',
      overdue: true,
    });
  if (work.desk && work.desk.unassigned > 0)
    rows.push({
      id: 'help_unassigned:desk',
      kind: 'help_unassigned',
      count: work.desk.unassigned,
      href: '/staff/help/queue?filter=unassigned',
    });
  if (work.confidential && work.confidential.late > 0)
    rows.push({
      id: 'confidential_late:committee',
      kind: 'confidential_late',
      count: work.confidential.late,
      href: '/staff/confidential',
      overdue: true,
    });
  return rows;
}

/** What learning asks of a person (the module's own read). */
export interface LearningWorkFact {
  myTraining: { count: number; overdue: number; firstDue: string } | null;
  myCertificates: { count: number; expired: number; firstExpiry: string } | null;
  toConfirm: { count: number } | null;
  teamOverdue: { count: number; oldest: string } | null;
}

/** Own training and certificates, then what a manager or HR has waiting. */
export function learningRows(work: LearningWorkFact): NeedRow[] {
  const rows: NeedRow[] = [];
  if (work.myTraining)
    rows.push({
      id: 'learning_due:mine',
      kind: 'learning_due',
      count: work.myTraining.count,
      href: '/staff/learning',
      dueOn: work.myTraining.firstDue,
      overdue: work.myTraining.overdue > 0,
    });
  if (work.myCertificates)
    rows.push({
      id: 'learning_certificate:mine',
      kind: 'learning_certificate',
      count: work.myCertificates.count,
      href: '/staff/learning',
      dueOn: work.myCertificates.firstExpiry,
      overdue: work.myCertificates.expired > 0,
    });
  if (work.teamOverdue)
    rows.push({
      id: 'learning_team:overdue',
      kind: 'learning_team',
      count: work.teamOverdue.count,
      href: '/staff/learning/tracking',
      dueOn: work.teamOverdue.oldest,
      overdue: true,
    });
  if (work.toConfirm)
    rows.push({
      id: 'learning_confirm:waiting',
      kind: 'learning_confirm',
      count: work.toConfirm.count,
      href: '/staff/learning/certifications',
    });
  return rows;
}
