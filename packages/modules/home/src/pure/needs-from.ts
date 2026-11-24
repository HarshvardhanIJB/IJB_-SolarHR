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
      href: '/staff/welcome',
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
