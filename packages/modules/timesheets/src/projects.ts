import { and, asc, eq, inArray } from '@solarhr/db/orm';
import {
  departments,
  expenseDimensions,
  legalEntities,
  timesheetProjects,
  timesheetProjectTasks,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ValidationError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { saveDimension } from '@solarhr/module-expenses';
import { AUDIT } from './constants';
import { today } from './context';
import { timesheetPermissions as p } from './permissions';
import { isDate } from './pure';

/*
 * Projects. The list is the expense register (kind `project`): one code and name for money and for
 * hours. What timesheets add to each is kept here: the company, client and site, who may log to it
 * and its tasks. A project with nothing added is open to everyone.
 */

export type ProjectAccess = 'everyone' | 'teams' | 'closed';

export interface TaskView {
  id: string;
  name: string;
  active: boolean;
}

export interface ProjectView {
  id: string;
  code: string;
  name: string;
  startsOn: string;
  endsOn: string | null;
  /** In force today. */
  active: boolean;
  legalEntityId: string | null;
  legalEntityName: string | null;
  clientName: string | null;
  siteName: string | null;
  access: ProjectAccess;
  teamPositionIds: string[];
  tasks: TaskView[];
}

/** Every project of the register with what timesheets know about it. No check: callers check. */
export async function allProjects(s: ScopedSession): Promise<ProjectView[]> {
  const orgId = s.actor.orgId;
  const register = await s.tx
    .select()
    .from(expenseDimensions)
    .where(and(eq(expenseDimensions.orgId, orgId), eq(expenseDimensions.kind, 'project')))
    .orderBy(asc(expenseDimensions.sortOrder), asc(expenseDimensions.code));
  const extras = await s.tx
    .select({ project: timesheetProjects, entity: legalEntities.legalName })
    .from(timesheetProjects)
    .leftJoin(legalEntities, eq(legalEntities.id, timesheetProjects.legalEntityId))
    .where(eq(timesheetProjects.orgId, orgId));
  const tasks = await s.tx
    .select()
    .from(timesheetProjectTasks)
    .where(eq(timesheetProjectTasks.orgId, orgId))
    .orderBy(asc(timesheetProjectTasks.name));
  const extraOf = new Map(extras.map((e) => [e.project.projectCode, e]));
  const on = await today(s);
  return register.map((r) => {
    const extra = extraOf.get(r.code);
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      startsOn: r.effectiveFrom,
      endsOn: r.effectiveTo,
      active: r.effectiveFrom <= on && (r.effectiveTo === null || r.effectiveTo >= on),
      legalEntityId: extra?.project.legalEntityId ?? null,
      legalEntityName: extra?.entity ?? null,
      clientName: extra?.project.clientName ?? null,
      siteName: extra?.project.siteName ?? null,
      access: (extra?.project.access as ProjectAccess | undefined) ?? 'everyone',
      teamPositionIds: extra?.project.teamPositionIds ?? [],
      tasks: tasks
        .filter((t) => t.projectCode === r.code)
        .map((t) => ({ id: t.id, name: t.name, active: t.active })),
    };
  });
}

export async function listProjects(s: ScopedSession): Promise<ProjectView[]> {
  if (!hasPermission(s.actor, p['timesheets.project.read'])) throw new AccessDeniedError();
  return allProjects(s);
}

/** May a person whose seats up the line are `line` log to the project on `date`? */
export function canLog(project: ProjectView, date: string, line: readonly string[]): boolean {
  if (project.startsOn > date || (project.endsOn !== null && project.endsOn < date)) return false;
  if (project.access === 'closed') return false;
  if (project.access === 'everyone') return true;
  return project.teamPositionIds.some((id) => line.includes(id));
}

export interface SaveProjectInput {
  /** Absent for a new project. */
  code: string;
  isNew: boolean;
  name: string;
  startsOn: string;
  endsOn: string | null;
  legalEntityId: string | null;
  clientName: string | null;
  siteName: string | null;
  access: ProjectAccess;
  teamPositionIds: string[];
  tasks: { id?: string | undefined; name: string; active: boolean }[];
}

const clean = (value: string | null): string | null => value?.trim() || null;

/**
 * Sets up a project for time. The register row itself (code, name, dates) is written through the
 * expense module, which asks its own permission; it is left alone when nothing of it changes.
 */
export async function saveProject(s: ScopedSession, input: SaveProjectInput): Promise<void> {
  if (!hasPermission(s.actor, p['timesheets.project.manage'])) throw new AccessDeniedError();
  const code = input.code.trim().toUpperCase();
  const name = input.name.trim();
  if (!isDate(input.startsOn) || (input.endsOn && !isDate(input.endsOn))) {
    throw new ValidationError('errors.timesheets.badDate');
  }
  if (input.access === 'teams' && input.teamPositionIds.length === 0) {
    throw new ValidationError('errors.timesheets.teamsNeeded');
  }
  const before = (await allProjects(s)).find((x) => x.code === code) ?? null;
  if (input.isNew && before) throw new ValidationError('errors.timesheets.codeTaken');
  if (!input.isNew && !before) throw new ValidationError('errors.timesheets.notFound');
  if (
    !before ||
    before.name !== name ||
    before.startsOn !== input.startsOn ||
    before.endsOn !== input.endsOn
  ) {
    await saveDimension(s, {
      ...(before ? { id: before.id } : {}),
      kind: 'project',
      code,
      name,
      effectiveFrom: input.startsOn,
      effectiveTo: input.endsOn,
    });
  }
  if (input.legalEntityId) {
    const [entity] = await s.tx
      .select({ id: legalEntities.id })
      .from(legalEntities)
      .where(
        and(eq(legalEntities.orgId, s.actor.orgId), eq(legalEntities.id, input.legalEntityId)),
      );
    if (!entity) throw new ValidationError('errors.timesheets.notFound');
  }
  const values = {
    legalEntityId: input.legalEntityId,
    clientName: clean(input.clientName),
    siteName: clean(input.siteName),
    access: input.access,
    teamPositionIds: input.access === 'teams' ? [...new Set(input.teamPositionIds)] : [],
    updatedBy: s.actor.userId,
  };
  await s.tx
    .insert(timesheetProjects)
    .values({ orgId: s.actor.orgId, projectCode: code, createdBy: s.actor.userId, ...values })
    .onConflictDoUpdate({
      target: [timesheetProjects.orgId, timesheetProjects.projectCode],
      set: { ...values, updatedAt: new Date() },
    });

  const existing = before?.tasks ?? [];
  const names = new Set<string>();
  for (const task of input.tasks) {
    const taskName = task.name.trim();
    if (taskName.length < 2 || taskName.length > 80 || names.has(taskName.toLowerCase())) {
      throw new ValidationError('errors.timesheets.taskName');
    }
    names.add(taskName.toLowerCase());
    if (task.id) {
      if (!existing.some((e) => e.id === task.id)) {
        throw new ValidationError('errors.timesheets.notFound');
      }
      await s.tx
        .update(timesheetProjectTasks)
        .set({ name: taskName, active: task.active, updatedBy: s.actor.userId })
        .where(
          and(
            eq(timesheetProjectTasks.orgId, s.actor.orgId),
            eq(timesheetProjectTasks.id, task.id),
          ),
        );
    } else {
      await s.tx.insert(timesheetProjectTasks).values({
        orgId: s.actor.orgId,
        projectCode: code,
        name: taskName,
        active: task.active,
        createdBy: s.actor.userId,
      });
    }
  }
  await s.audit({
    action: before ? 'timesheets.project.update' : 'timesheets.project.create',
    entityType: AUDIT.project,
    entityId: code,
    ...(before
      ? {
          before: {
            access: before.access,
            teamPositionIds: before.teamPositionIds,
            legalEntityId: before.legalEntityId,
            tasks: before.tasks.map((t) => `${t.name}${t.active ? '' : ' (off)'}`),
          },
        }
      : {}),
    after: {
      access: input.access,
      teamPositionIds: values.teamPositionIds,
      legalEntityId: input.legalEntityId,
      tasks: input.tasks.map((t) => `${t.name.trim()}${t.active ? '' : ' (off)'}`),
    },
  });
}

/** Names of departments by id (used by the settings screen and reports). */
export async function departmentNames(s: ScopedSession, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, string>();
  const rows = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(and(eq(departments.orgId, s.actor.orgId), inArray(departments.id, [...ids])));
  return new Map(rows.map((r) => [r.id, r.name]));
}
