import { and, asc, desc, eq, inArray, sql } from '@solarhr/db/orm';
import { automationRules, automationTasks, orgs, users, type Executor } from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  NotFoundError,
  ConflictError,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT } from './permissions';

/*
 * The tasks rules make. No permission reaches them: a task is read by the person it is for and by
 * the owner of the rule that made it, and closed by the person it is for.
 */

export interface TaskItem {
  text: string;
  done: boolean;
}

export interface TaskView {
  id: string;
  title: string;
  items: TaskItem[];
  dueDate: string;
  status: 'open' | 'done';
  overdue: boolean;
  ruleName: string;
}

function me(s: ScopedSession): string {
  if (!s.actor.userId || s.actor.userType !== 'staff') throw new AccessDeniedError();
  return s.actor.userId;
}

async function today(ex: Executor, orgId: string, now: Date): Promise<string> {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata', now);
}

export async function listMyTasks(
  s: ScopedSession,
  options: { includeDone?: boolean | undefined; now?: Date | undefined } = {},
): Promise<{ today: string; tasks: TaskView[] }> {
  const userId = me(s);
  const on = await today(s.tx, s.actor.orgId, options.now ?? new Date());
  const rows = await s.tx
    .select({ task: automationTasks, ruleName: automationRules.name })
    .from(automationTasks)
    .innerJoin(automationRules, eq(automationRules.id, automationTasks.ruleId))
    .where(
      and(
        eq(automationTasks.orgId, s.actor.orgId),
        eq(automationTasks.assigneeUserId, userId),
        options.includeDone ? undefined : eq(automationTasks.status, 'open'),
      ),
    )
    .orderBy(desc(sql`${automationTasks.status} = 'open'`), asc(automationTasks.dueDate))
    .limit(200);
  return {
    today: on,
    tasks: rows.map(({ task, ruleName }) => ({
      id: task.id,
      title: task.title,
      items: task.items,
      dueDate: task.dueDate,
      status: task.status as TaskView['status'],
      overdue: task.status === 'open' && task.dueDate < on,
      ruleName,
    })),
  };
}

/** How many of my tasks are open and overdue, and the next due date: one query, for the home. */
export async function myTaskSummary(
  s: ScopedSession,
  on: string,
): Promise<{ open: number; overdue: number; nextDue: string | null }> {
  const userId = me(s);
  const result = await s.tx.execute<{ open: number; overdue: number; next_due: string | null }>(sql`
    select count(*)::int as open,
           count(*) filter (where due_date < ${on}::date)::int as overdue,
           min(due_date)::text as next_due
      from automation_tasks
     where org_id = ${s.actor.orgId}::uuid and assignee_user_id = ${userId}::uuid
       and status = 'open'`);
  const row = result.rows[0];
  return { open: row?.open ?? 0, overdue: row?.overdue ?? 0, nextDue: row?.next_due ?? null };
}

async function mine(s: ScopedSession, taskId: string) {
  const userId = me(s);
  const [task] = await s.tx
    .select()
    .from(automationTasks)
    .where(
      and(
        eq(automationTasks.orgId, s.actor.orgId),
        eq(automationTasks.id, taskId),
        eq(automationTasks.assigneeUserId, userId),
      ),
    )
    .for('update');
  if (!task) throw new NotFoundError('errors.automation.taskNotFound');
  if (task.status !== 'open') throw new ConflictError('errors.automation.taskDone');
  return task;
}

export async function setTaskItem(
  s: ScopedSession,
  input: { taskId: string; index: number; done: boolean },
): Promise<void> {
  const task = await mine(s, input.taskId);
  if (!task.items[input.index]) throw new NotFoundError('errors.automation.taskNotFound');
  await s.tx
    .update(automationTasks)
    .set({
      items: task.items.map((item, i) =>
        i === input.index ? { ...item, done: input.done } : item,
      ),
    })
    .where(eq(automationTasks.id, task.id));
}

export async function completeTask(s: ScopedSession, taskId: string): Promise<void> {
  const task = await mine(s, taskId);
  await s.tx
    .update(automationTasks)
    .set({ status: 'done', doneAt: new Date() })
    .where(eq(automationTasks.id, task.id));
  await s.audit({
    action: 'automation.task.done',
    entityType: AUDIT.task,
    entityId: task.id,
    before: { status: 'open' },
    after: { status: 'done' },
  });
}

/** The tasks a rule made, for its owner; anybody else is told of none. */
export async function ruleTasks(
  s: ScopedSession,
  rule: { id: string; ownerUserId: string },
): Promise<(Omit<TaskView, 'ruleName' | 'overdue'> & { assigneeName: string })[]> {
  if (rule.ownerUserId !== s.actor.userId) return [];
  const rows = await s.tx
    .select()
    .from(automationTasks)
    .where(and(eq(automationTasks.orgId, s.actor.orgId), eq(automationTasks.ruleId, rule.id)))
    .orderBy(desc(automationTasks.createdAt))
    .limit(100);
  const ids = [...new Set(rows.map((r) => r.assigneeUserId))];
  const names = new Map(
    ids.length === 0
      ? []
      : (
          await s.tx
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(inArray(users.id, ids))
        ).map((u) => [u.id, u.name]),
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    items: r.items,
    dueDate: r.dueDate,
    status: r.status as TaskView['status'],
    assigneeName: names.get(r.assigneeUserId) ?? '',
  }));
}
