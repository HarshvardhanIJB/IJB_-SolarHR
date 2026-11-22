import { and, asc, eq, inArray, isNull, or } from '@solarhr/db/orm';
import { joinings, joiningTasks, roles, users } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  hasPermission,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { usersWithPermission } from '@solarhr/module-recruitment';
import { appliesTo, type Facts } from './applicability';
import {
  addEvent,
  auditJoining,
  joiningsResource,
  orgToday,
  requireStaff,
  roleKeysOf,
  sessionToday,
  trustedSession,
  userNames,
  usersWithRole,
  type JoiningRow,
} from './context';
import { isTaskOverdue, nextTaskState, taskDueDate, type TaskAction } from './logic';
import { managerForSeat } from './lookup';
import { joiningEvents, notifyQuietly, STAFF_LINKS } from './notify';
import { AUDIT, joiningPermissions as p } from './permissions';
import { taskTemplatesAsOf } from './settings';

/*
 * The joining tasks (ONB-08): made from the task templates in force when the joining starts, owned
 * by HR, the reporting manager, a role, the buddy or the joiner, due relative to the joining date.
 * An owner reaches their own tasks without any hiring permission; HR reaches every task in scope.
 */

export type TaskRow = typeof joiningTasks.$inferSelect;
export const TASK_NOTE = { min: 5, max: 300 } as const;

export const joiningFacts = (row: Pick<JoiningRow, 'facts' | 'departmentId'>): Facts => ({
  ...(row.facts as Facts),
  departmentId: row.departmentId,
});

/** Adds the tasks that apply and are not there yet. Returns the rows added. */
export async function createTasks(
  t: ScopedSession,
  joining: JoiningRow,
  today: string,
  options: { announce?: boolean } = {},
): Promise<TaskRow[]> {
  const orgId = t.actor.orgId;
  const facts = joiningFacts(joining);
  const templates = (await taskTemplatesAsOf(t.tx, orgId, today)).filter((tpl) =>
    appliesTo(tpl.conditions, facts),
  );
  if (templates.length === 0) return [];
  const manager = templates.some((tpl) => tpl.ownerKind === 'reporting_manager')
    ? await managerForSeat(t, joining.positionId, joining.joiningDate).catch(() => null)
    : null;
  const rows = await t.tx
    .insert(joiningTasks)
    .values(
      templates.map((tpl) => ({
        orgId,
        joiningId: joining.id,
        templateId: tpl.id,
        key: tpl.key,
        title: tpl.title,
        description: tpl.description,
        ownerKind: tpl.ownerKind,
        ownerRoleKey: tpl.ownerRoleKey,
        assigneeUserId:
          tpl.ownerKind === 'reporting_manager'
            ? (manager?.userId ?? null)
            : tpl.ownerKind === 'buddy'
              ? joining.buddyUserId
              : null,
        dueOffsetDays: tpl.dueOffsetDays,
        dueDate: taskDueDate(joining.joiningDate, tpl.dueOffsetDays),
        blocksConversion: tpl.blocksConversion,
        sortOrder: tpl.sortOrder,
        createdBy: t.actor.userId,
        updatedBy: t.actor.userId,
      })),
    )
    .onConflictDoNothing()
    .returning();
  if (rows.length > 0 && options.announce !== false) await announceTasks(t, joining, rows);
  return rows;
}

/** Tells each owner about the tasks that are theirs: people by name, a role to everyone who holds it, HR by permission. */
async function announceTasks(
  t: ScopedSession,
  joining: JoiningRow,
  rows: TaskRow[],
): Promise<void> {
  const orgId = t.actor.orgId;
  const today = await orgToday(t.tx, orgId);
  const facts = joining.facts as { candidateName?: string };
  const joinerName = facts.candidateName ?? '';
  const hr = (await usersWithPermission(t.tx, orgId, p['joining.record.manage'], today)).map(
    (u) => u.id,
  );
  for (const task of rows) {
    if (task.ownerKind === 'joiner') continue;
    let recipients: (string | null)[] = [];
    if (task.assigneeUserId) recipients = [task.assigneeUserId];
    else if (task.ownerKind === 'role' && task.ownerRoleKey)
      recipients = await usersWithRole(t.tx, orgId, task.ownerRoleKey, today);
    else if (task.ownerKind === 'hr' || task.ownerKind === 'reporting_manager') recipients = hr;
    await notifyQuietly(
      t,
      joiningEvents.taskAssigned,
      recipients,
      { taskTitle: task.title, joinerName, dueDate: task.dueDate },
      STAFF_LINKS.myTasks,
    );
  }
}

// --------------------------------------------------------------------------------- reading

export interface TaskView {
  id: string;
  joiningId: string;
  key: string;
  title: string;
  description: string;
  ownerKind: TaskRow['ownerKind'];
  ownerRoleName: string | null;
  assigneeUserId: string | null;
  assigneeName: string | null;
  dueDate: string;
  overdue: boolean;
  blocksConversion: boolean;
  status: TaskRow['status'];
  note: string | null;
  closedByName: string | null;
  closedAt: string | null;
}

export async function viewTasks(
  s: ScopedSession,
  rows: readonly TaskRow[],
  today: string,
): Promise<TaskView[]> {
  const names = await userNames(
    s.tx,
    rows.flatMap((r) => [r.assigneeUserId, r.closedBy]),
  );
  const roleKeys = [
    ...new Set(rows.map((r) => r.ownerRoleKey).filter((k): k is string => Boolean(k))),
  ];
  const roleRows = roleKeys.length
    ? await s.tx
        .select({ key: roles.key, name: roles.name })
        .from(roles)
        .where(and(eq(roles.orgId, s.actor.orgId), inArray(roles.key, roleKeys)))
    : [];
  const roleName = new Map(roleRows.map((r) => [r.key, r.name]));
  return rows.map((r) => ({
    id: r.id,
    joiningId: r.joiningId,
    key: r.key,
    title: r.title,
    description: r.description,
    ownerKind: r.ownerKind,
    ownerRoleName: r.ownerRoleKey ? (roleName.get(r.ownerRoleKey) ?? r.ownerRoleKey) : null,
    assigneeUserId: r.assigneeUserId,
    assigneeName: r.assigneeUserId ? (names.get(r.assigneeUserId) ?? null) : null,
    dueDate: r.dueDate,
    overdue: isTaskOverdue(
      { status: r.status as 'open' | 'done' | 'not_needed' | 'cancelled', dueDate: r.dueDate },
      today,
    ),
    blocksConversion: r.blocksConversion,
    status: r.status,
    note: r.note,
    closedByName: r.closedBy ? (names.get(r.closedBy) ?? null) : null,
    closedAt: r.closedAt?.toISOString() ?? null,
  }));
}

export async function tasksOf(s: ScopedSession, joiningId: string): Promise<TaskRow[]> {
  return s.tx
    .select()
    .from(joiningTasks)
    .where(and(eq(joiningTasks.orgId, s.actor.orgId), eq(joiningTasks.joiningId, joiningId)))
    .orderBy(asc(joiningTasks.dueDate), asc(joiningTasks.sortOrder), asc(joiningTasks.key));
}

export interface MyTask extends TaskView {
  joinerName: string;
  joiningDate: string;
  joiningStatus: string;
  positionTitle: string;
}

/**
 * The tasks of the signed-in staff member: the ones assigned to them, plus the open ones of a role
 * they hold that nobody has taken. No hiring permission is needed. Done tasks stay in view on request
 * so a finished list does not look empty.
 */
export async function listMyTasks(
  s: ScopedSession,
  options: { includeClosed?: boolean | undefined } = {},
): Promise<{ today: string; tasks: MyTask[] }> {
  const userId = requireStaff(s);
  const orgId = s.actor.orgId;
  const today = await sessionToday(s);
  const myRoles = await roleKeysOf(s.tx, orgId, userId, today);
  const mine = or(
    eq(joiningTasks.assigneeUserId, userId),
    myRoles.length
      ? and(isNull(joiningTasks.assigneeUserId), inArray(joiningTasks.ownerRoleKey, myRoles))
      : undefined,
  );
  // Rows are read as the system: the owner's right comes from owning the task, not from a permission.
  const t = trustedSession(s);
  const rows = await t.tx
    .select({ task: joiningTasks, joining: joinings })
    .from(joiningTasks)
    .innerJoin(joinings, eq(joinings.id, joiningTasks.joiningId))
    .where(
      and(
        eq(joiningTasks.orgId, orgId),
        mine,
        options.includeClosed
          ? inArray(joiningTasks.status, ['open', 'done', 'not_needed'])
          : eq(joiningTasks.status, 'open'),
        inArray(joinings.status, ['preparing', 'joined']),
      ),
    )
    .orderBy(asc(joiningTasks.dueDate), asc(joiningTasks.key), asc(joiningTasks.createdAt));
  const views = await viewTasks(
    t,
    rows.map((r) => r.task),
    today,
  );
  return {
    today,
    tasks: views.map((view, i) => {
      const joining = rows[i]!.joining;
      const facts = joining.facts as { candidateName?: string; positionTitle?: string };
      return {
        ...view,
        joinerName: facts.candidateName ?? '',
        joiningDate: joining.joiningDate,
        joiningStatus: joining.status,
        positionTitle: facts.positionTitle ?? '',
      };
    }),
  };
}

// ---------------------------------------------------------------------------------- acting

type How = 'owner' | 'role' | 'hr';

async function taskAccess(
  s: ScopedSession,
  taskId: string,
): Promise<{ task: TaskRow; joining: JoiningRow; how: How }> {
  const userId = requireStaff(s);
  const orgId = s.actor.orgId;
  const t = trustedSession(s);
  const [row] = await t.tx
    .select({ task: joiningTasks, joining: joinings })
    .from(joiningTasks)
    .innerJoin(joinings, eq(joinings.id, joiningTasks.joiningId))
    .where(and(eq(joiningTasks.orgId, orgId), eq(joiningTasks.id, taskId)))
    .for('update', { of: joiningTasks });
  if (!row) throw new NotFoundError();
  const { task, joining } = row;
  if (task.assigneeUserId === userId) return { task, joining, how: 'owner' };
  if (hasPermission(s.actor, p['joining.record.manage'])) {
    const scope = await s.where(joiningsResource, p['joining.record.manage']);
    const [visible] = await s.tx
      .select({ id: joinings.id })
      .from(joinings)
      .where(and(scope, eq(joinings.id, joining.id)));
    if (visible) return { task, joining, how: 'hr' };
  }
  if (!task.assigneeUserId && task.ownerKind === 'role' && task.ownerRoleKey) {
    const today = await sessionToday(s);
    if ((await roleKeysOf(s.tx, orgId, userId, today)).includes(task.ownerRoleKey))
      return { task, joining, how: 'role' };
  }
  throw new NotFoundError();
}

async function close(
  s: ScopedSession,
  taskId: string,
  action: Extract<TaskAction, 'done' | 'not_needed'>,
  note: string | null,
): Promise<TaskRow> {
  const { task, joining, how } = await taskAccess(s, taskId);
  const to = nextTaskState(task.status as 'open', action);
  if (!to || joining.status === 'did_not_join')
    throw new ConflictError('errors.joining.taskClosed');
  const [updated] = await s.tx
    .update(joiningTasks)
    .set({
      status: to,
      note,
      closedBy: s.actor.userId,
      closedAt: new Date(),
      updatedBy: s.actor.userId,
    })
    .where(eq(joiningTasks.id, task.id))
    .returning();
  await addEvent(s, {
    joiningId: joining.id,
    kind: `task_${to}`,
    detail: { key: task.key, how, task: task.title },
  });
  await s.audit({
    action: `joining.task.${to}`,
    entityType: AUDIT.task,
    entityId: task.id,
    before: { status: task.status },
    after: { status: to },
    metadata: { joiningId: joining.id, key: task.key, how, noteGiven: Boolean(note) },
  });
  return updated!;
}

/** The owner (or HR) marks a task done, with a note if they like. */
export async function completeTask(
  s: ScopedSession,
  taskId: string,
  input: { note?: string | null } = {},
): Promise<void> {
  const note = input.note?.trim() || null;
  if (note && note.length > TASK_NOTE.max) throw new ValidationError('errors.joining.noteTooLong');
  await close(s, taskId, 'done', note);
}

/** The owner (or HR) says the task is not needed for this joiner and why. */
export async function markTaskNotNeeded(
  s: ScopedSession,
  taskId: string,
  input: { reason: string },
): Promise<void> {
  const reason = (input.reason ?? '').trim();
  if (reason.length < TASK_NOTE.min || reason.length > TASK_NOTE.max)
    throw new ValidationError('errors.joining.reasonRequired');
  await close(s, taskId, 'not_needed', reason);
}

/** HR hands a task to one person. They must be an active staff login; they are told. */
export async function reassignTask(
  s: ScopedSession,
  taskId: string,
  input: { userId: string },
): Promise<void> {
  const { task, joining, how } = await taskAccess(s, taskId);
  if (how !== 'hr') throw new AccessDeniedError();
  if (task.status !== 'open') throw new ConflictError('errors.joining.taskClosed');
  const [user] = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        eq(users.orgId, s.actor.orgId),
        eq(users.id, input.userId),
        eq(users.userType, 'staff'),
        eq(users.status, 'active'),
      ),
    );
  if (!user) throw new ValidationError('errors.joining.unknownPerson');
  await s.tx
    .update(joiningTasks)
    .set({ assigneeUserId: user.id, updatedBy: s.actor.userId })
    .where(eq(joiningTasks.id, task.id));
  await addEvent(s, {
    joiningId: joining.id,
    kind: 'task_reassigned',
    detail: { key: task.key, task: task.title, assignee: user.name },
  });
  await s.audit({
    action: 'joining.task.reassign',
    entityType: AUDIT.task,
    entityId: task.id,
    before: { assigneeUserId: task.assigneeUserId },
    after: { assigneeUserId: user.id },
    metadata: { joiningId: joining.id, key: task.key },
  });
  await notifyQuietly(
    trustedSession(s),
    joiningEvents.taskAssigned,
    [user.id],
    {
      taskTitle: task.title,
      joinerName: (joining.facts as { candidateName?: string }).candidateName ?? '',
      dueDate: task.dueDate,
    },
    STAFF_LINKS.myTasks,
  );
}

/** Staff who can be given a task (names only), for the reassignment picker. */
export async function listAssignableStaff(
  s: ScopedSession,
): Promise<{ id: string; name: string }[]> {
  requireStaff(s);
  if (!hasPermission(s.actor, p['joining.record.manage'])) throw new AccessDeniedError();
  return s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(eq(users.orgId, s.actor.orgId), eq(users.userType, 'staff'), eq(users.status, 'active')),
    )
    .orderBy(asc(users.name));
}

/** Adds the tasks of templates that came into force after the joining started. HR only. */
export async function refreshTasks(
  s: ScopedSession,
  joiningId: string,
): Promise<{ added: number }> {
  requireStaff(s);
  if (!hasPermission(s.actor, p['joining.record.manage'])) throw new AccessDeniedError();
  const scope = await s.where(joiningsResource, p['joining.record.manage']);
  const [joining] = await s.tx
    .select()
    .from(joinings)
    .where(and(scope, eq(joinings.id, joiningId)))
    .for('update');
  if (!joining) throw new NotFoundError();
  if (joining.status !== 'preparing') throw new ConflictError('errors.joining.notPreparing');
  const added = await createTasks(trustedSession(s), joining, await sessionToday(s));
  if (added.length > 0) {
    await addEvent(s, { joiningId, kind: 'tasks_refreshed', detail: { added: added.length } });
    await auditJoining(s, joiningId, 'joining.tasks.refresh', { added: added.length });
  }
  return { added: added.length };
}

/** Moves the due dates of open tasks to a new joining date (each task keeps its own offset). */
export async function moveTaskDates(
  s: ScopedSession,
  joiningId: string,
  newJoiningDate: string,
): Promise<TaskRow[]> {
  const open = await s.tx
    .select()
    .from(joiningTasks)
    .where(and(eq(joiningTasks.joiningId, joiningId), eq(joiningTasks.status, 'open')));
  for (const task of open) {
    await s.tx
      .update(joiningTasks)
      .set({ dueDate: taskDueDate(newJoiningDate, task.dueOffsetDays), updatedBy: s.actor.userId })
      .where(eq(joiningTasks.id, task.id));
  }
  return open;
}
