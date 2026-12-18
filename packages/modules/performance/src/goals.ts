import { and, asc, desc, eq, gte, inArray, lte, ne, or, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  departments,
  performanceCycles,
  performanceGoalChanges,
  performanceGoalCheckins,
  performanceGoals,
  people,
  users,
  type PerformanceGoalRow,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  hasPermission,
  notify,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { personCondition } from '@solarhr/module-people';
import {
  AUDIT,
  GOAL_CHANGE_ENTITY,
  GOAL_CONFIDENCE,
  GOAL_LEVELS,
  GOAL_UNITS,
  type GoalConfidence,
  type GoalLevel,
  type GoalUnit,
} from './constants';
import { now as clockNow } from './clock';
import {
  deskSession,
  inScope,
  orgToday,
  ownPersonOrNull,
  personNames,
  seatBook,
  userOf,
  type OwnPerson,
} from './context';
import { performanceEvents } from './events';
import { performancePermissions as p } from './permissions';
import { isGoalLocked, progressPercent, weightLeft } from './pure';

/*
 * Goals. company → department → individual: a goal aligns to the one above it. A goal has a measure
 * (start, target, unit), a weight, a due date and an owner; progress comes from the latest check-in
 * (check-ins are never edited). Reading: company and department goals are visible to every staff
 * member; an individual goal to the people `performance.goal.read` reaches. A person's goal is
 * written by the person, their direct manager and HR; further up the line reads it. After the lock
 * date of a goal's cycle every change leaves its trail on a change row and in the audit log: the
 * person's own waits for the manager's agreement (an approval); the manager's or HR's, an addition
 * included, needs a reason, applies at once and is told to the person.
 */

export interface GoalView {
  id: string;
  level: GoalLevel;
  title: string;
  description: string | null;
  ownerPersonId: string | null;
  ownerName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  parentGoalId: string | null;
  parentTitle: string | null;
  cycleId: string | null;
  unit: GoalUnit;
  /** Whole units as text (paise for an amount). */
  startValue: string;
  targetValue: string;
  currentValue: string;
  weight: number;
  dueDate: string;
  status: PerformanceGoalRow['status'];
  progressPct: number;
  confidence: GoalConfidence | null;
  lastCheckinOn: string | null;
  /** The goal's cycle has passed its lock date. */
  locked: boolean;
  /** The viewer may change it (through the manager's agreement when locked) or check in on it. */
  canManage: boolean;
  /** Added by the manager or HR after the cycle's lock date. */
  addedAfterLock: boolean;
  /** The goal is the viewer's own. */
  mine: boolean;
}

const GOAL_FIELDS = [
  'title',
  'description',
  'targetValue',
  'startValue',
  'weight',
  'dueDate',
  'status',
] as const;
type GoalField = (typeof GOAL_FIELDS)[number];
export interface GoalPatch {
  title?: string | undefined;
  description?: string | null | undefined;
  targetValue?: bigint | undefined;
  startValue?: bigint | undefined;
  weight?: number | undefined;
  dueDate?: string | undefined;
  status?: 'active' | 'achieved' | 'dropped' | undefined;
}

const definedKeys = (patch: GoalPatch): string[] =>
  Object.entries(patch)
    .filter(([, v]) => v !== undefined)
    .map(([k]) => k);

const asText = (v: unknown): string | number | null => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return v;
  return String(v);
};

const isDate = (v: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

function validateText(title: string, description: string | null | undefined): void {
  const t = title.trim();
  if (t.length < 3 || t.length > 200) throw new ValidationError('errors.performance.goalTitle');
  if (description && description.length > 2000)
    throw new ValidationError('errors.performance.goalDescription');
}

async function cycleLock(
  s: ScopedSession,
  cycleId: string | null,
  today: string,
): Promise<{ locked: boolean; lockDate: string | null; closed: boolean; name: string }> {
  if (!cycleId) return { locked: false, lockDate: null, closed: false, name: '' };
  const [cycle] = await s.tx
    .select({
      lock: performanceCycles.goalLockDate,
      status: performanceCycles.status,
      name: performanceCycles.name,
    })
    .from(performanceCycles)
    .where(and(eq(performanceCycles.orgId, s.actor.orgId), eq(performanceCycles.id, cycleId)));
  if (!cycle) throw new NotFoundError('errors.performance.cycleNotFound');
  return {
    locked: isGoalLocked(cycle.lock, today),
    lockDate: cycle.lock,
    closed: cycle.status === 'closed',
    name: cycle.name,
  };
}

async function loadGoal(s: ScopedSession, id: string, lock = false): Promise<PerformanceGoalRow> {
  const where = and(eq(performanceGoals.orgId, s.actor.orgId), eq(performanceGoals.id, id));
  const [row] = lock
    ? await s.tx.select().from(performanceGoals).where(where).for('update')
    : await s.tx.select().from(performanceGoals).where(where);
  if (!row) throw new NotFoundError('errors.performance.goalNotFound');
  return row;
}

/** Whether the viewer may read a goal at all. */
async function canRead(s: ScopedSession, goal: PerformanceGoalRow): Promise<boolean> {
  if (!hasPermission(s.actor, p['performance.goal.read'])) return false;
  if (goal.level !== 'individual') return true;
  return goal.ownerPersonId ? inScope(s, goal.ownerPersonId, p['performance.goal.read']) : false;
}

/** Who writes a person's goal: the person, their direct manager, or HR. Nobody else. */
type GoalWriter = 'person' | 'manager' | 'hr';

async function goalWriter(
  s: ScopedSession,
  ownerPersonId: string,
  own: OwnPerson | null,
  today: string,
): Promise<GoalWriter | null> {
  if (!hasPermission(s.actor, p['performance.goal.manage'])) return null;
  if (own?.personId === ownerPersonId) return 'person';
  // The direct manager is the reporting line's own answer, not anyone who has the person in scope.
  if (
    own &&
    (await seatBook(s, today)).byPerson.get(ownerPersonId)?.managerPersonId === own.personId &&
    (await inScope(s, ownerPersonId, p['performance.goal.read']))
  )
    return 'manager';
  return (await inScope(deskSession(s), ownerPersonId, p['performance.goal.manage'])) ? 'hr' : null;
}

/** Whether the viewer may set, change or check in on a goal. */
async function canManage(s: ScopedSession, goal: PerformanceGoalRow): Promise<boolean> {
  if (goal.level !== 'individual') return hasPermission(s.actor, p['performance.goal.org.manage']);
  if (!goal.ownerPersonId) return false;
  const own = await ownPersonOrNull(s);
  return (await goalWriter(s, goal.ownerPersonId, own, await orgToday(s))) !== null;
}

async function requireRead(s: ScopedSession, id: string): Promise<PerformanceGoalRow> {
  const goal = await loadGoal(s, id);
  if (!(await canRead(s, goal))) throw new NotFoundError('errors.performance.goalNotFound');
  return goal;
}

async function requireManage(
  s: ScopedSession,
  id: string,
  lock = false,
): Promise<PerformanceGoalRow> {
  const goal = await requireRead(s, id);
  if (!(await canManage(s, goal)))
    throw goal.level === 'individual'
      ? new AccessDeniedError('errors.performance.notGoalWriter')
      : new AccessDeniedError();
  return lock ? loadGoal(s, id, true) : goal;
}

async function viewsOf(s: ScopedSession, rows: PerformanceGoalRow[]): Promise<GoalView[]> {
  if (rows.length === 0) return [];
  const today = await orgToday(s);
  const own = await ownPersonOrNull(s);
  const names = await personNames(
    s,
    rows.map((r) => r.ownerPersonId),
  );
  const parents = new Map<string, string>();
  const parentIds = [...new Set(rows.map((r) => r.parentGoalId).filter((x): x is string => !!x))];
  if (parentIds.length > 0) {
    const found = await s.tx
      .select({ id: performanceGoals.id, title: performanceGoals.title })
      .from(performanceGoals)
      .where(
        and(eq(performanceGoals.orgId, s.actor.orgId), inArray(performanceGoals.id, parentIds)),
      );
    for (const row of found) parents.set(row.id, row.title);
  }
  const deptIds = [...new Set(rows.map((r) => r.departmentId).filter((x): x is string => !!x))];
  const deptNames = new Map<string, string>();
  if (deptIds.length > 0) {
    const found = await s.tx
      .select({ id: departments.id, name: departments.name })
      .from(departments)
      .where(and(eq(departments.orgId, s.actor.orgId), inArray(departments.id, deptIds)));
    for (const row of found) deptNames.set(row.id, row.name);
  }
  const cycleIds = [...new Set(rows.map((r) => r.cycleId).filter((x): x is string => !!x))];
  const locks = new Map<string, string>();
  if (cycleIds.length > 0) {
    const found = await s.tx
      .select({ id: performanceCycles.id, lock: performanceCycles.goalLockDate })
      .from(performanceCycles)
      .where(
        and(eq(performanceCycles.orgId, s.actor.orgId), inArray(performanceCycles.id, cycleIds)),
      );
    for (const row of found) locks.set(row.id, row.lock);
  }
  // Whose goals the viewer writes: their own, their direct reports', and all an HR desk reaches.
  const managed = new Set<string>();
  const owners = [...new Set(rows.map((r) => r.ownerPersonId).filter((x): x is string => !!x))];
  if (hasPermission(s.actor, p['performance.goal.manage']) && owners.length > 0) {
    const desk = deskSession(s);
    if (hasPermission(desk.actor, p['performance.goal.manage'])) {
      const condition = await personCondition(desk, p['performance.goal.manage']);
      const found = await s.tx
        .select({ id: people.id })
        .from(people)
        .where(and(condition, inArray(people.id, owners)));
      for (const row of found) managed.add(row.id);
    }
    if (own) {
      managed.add(own.personId);
      const rest = owners.filter((id) => !managed.has(id));
      if (rest.length > 0) {
        const book = await seatBook(s, today);
        for (const id of rest)
          if (book.byPerson.get(id)?.managerPersonId === own.personId) managed.add(id);
      }
    }
  }
  // An addition after the lock date is the change row with nothing before it.
  const additions = await s.tx
    .select({ goalId: performanceGoalChanges.goalId })
    .from(performanceGoalChanges)
    .where(
      and(
        eq(performanceGoalChanges.orgId, s.actor.orgId),
        inArray(
          performanceGoalChanges.goalId,
          rows.map((r) => r.id),
        ),
        sql`${performanceGoalChanges.before} = '{}'::jsonb`,
      ),
    );
  const added = new Set(additions.map((a) => a.goalId));
  const orgManage = hasPermission(s.actor, p['performance.goal.org.manage']);
  return rows.map((r) => ({
    id: r.id,
    level: r.level as GoalLevel,
    title: r.title,
    description: r.description,
    ownerPersonId: r.ownerPersonId,
    ownerName: r.ownerPersonId ? (names.get(r.ownerPersonId) ?? null) : null,
    departmentId: r.departmentId,
    departmentName: r.departmentId ? (deptNames.get(r.departmentId) ?? null) : null,
    parentGoalId: r.parentGoalId,
    parentTitle: r.parentGoalId ? (parents.get(r.parentGoalId) ?? null) : null,
    cycleId: r.cycleId,
    unit: r.unit as GoalUnit,
    startValue: r.startValue.toString(),
    targetValue: r.targetValue.toString(),
    currentValue: r.currentValue.toString(),
    weight: r.weight,
    dueDate: r.dueDate,
    status: r.status as PerformanceGoalRow['status'],
    progressPct: r.progressPct,
    confidence: (r.confidence as GoalConfidence | null) ?? null,
    lastCheckinOn: r.lastCheckinOn,
    locked: r.cycleId ? isGoalLocked(locks.get(r.cycleId), today) : false,
    canManage:
      r.level === 'individual'
        ? r.ownerPersonId !== null && managed.has(r.ownerPersonId)
        : orgManage,
    addedAfterLock: added.has(r.id),
    mine: own !== null && r.ownerPersonId === own.personId,
  }));
}

export interface ListGoalsInput {
  /** `mine`: the viewer's own; `team`: individual goals of people in scope other than the viewer; `company`: company and department goals. */
  view: 'mine' | 'team' | 'company';
  cycleId?: string | undefined;
  personId?: string | undefined;
  departmentId?: string | undefined;
}

/** Goals for a view, readable by the viewer. */
export async function listGoals(s: ScopedSession, input: ListGoalsInput): Promise<GoalView[]> {
  if (!hasPermission(s.actor, p['performance.goal.read'])) throw new AccessDeniedError();
  const cycleFilter = input.cycleId ? eq(performanceGoals.cycleId, input.cycleId) : undefined;
  if (input.view === 'company') {
    const rows = await s.tx
      .select()
      .from(performanceGoals)
      .where(
        and(
          eq(performanceGoals.orgId, s.actor.orgId),
          ne(performanceGoals.level, 'individual'),
          cycleFilter,
          input.departmentId ? eq(performanceGoals.departmentId, input.departmentId) : undefined,
        ),
      )
      .orderBy(
        asc(performanceGoals.level),
        asc(performanceGoals.dueDate),
        asc(performanceGoals.title),
      );
    return viewsOf(s, rows);
  }
  const own = await ownPersonOrNull(s);
  if (input.view === 'mine') {
    if (!own) return [];
    const rows = await s.tx
      .select()
      .from(performanceGoals)
      .where(
        and(
          eq(performanceGoals.orgId, s.actor.orgId),
          eq(performanceGoals.ownerPersonId, own.personId),
          cycleFilter,
        ),
      )
      .orderBy(
        desc(performanceGoals.weight),
        asc(performanceGoals.dueDate),
        asc(performanceGoals.title),
      );
    return viewsOf(s, rows);
  }
  const condition = await personCondition(s, p['performance.goal.read']);
  const rows = await s.tx
    .select({ goal: performanceGoals })
    .from(performanceGoals)
    .innerJoin(people, eq(people.id, performanceGoals.ownerPersonId))
    .where(
      and(
        eq(performanceGoals.orgId, s.actor.orgId),
        eq(performanceGoals.level, 'individual'),
        condition,
        own ? ne(performanceGoals.ownerPersonId, own.personId) : undefined,
        cycleFilter,
        input.personId ? eq(performanceGoals.ownerPersonId, input.personId) : undefined,
        input.departmentId ? eq(performanceGoals.departmentId, input.departmentId) : undefined,
      ),
    )
    .orderBy(asc(people.fullName), desc(performanceGoals.weight), asc(performanceGoals.title));
  return viewsOf(
    s,
    rows.map((r) => r.goal),
  );
}

export interface GoalInput {
  level: GoalLevel;
  title: string;
  description?: string | null | undefined;
  ownerPersonId?: string | null | undefined;
  departmentId?: string | null | undefined;
  parentGoalId?: string | null | undefined;
  cycleId?: string | null | undefined;
  unit: GoalUnit;
  startValue: bigint;
  targetValue: bigint;
  weight: number;
  dueDate: string;
  /** Needed when the manager or HR adds a goal after the lock date. */
  reason?: string | null | undefined;
}

const ABOVE: Record<GoalLevel, GoalLevel[]> = {
  company: [],
  department: ['company'],
  individual: ['department', 'company'],
};

/** Creates a goal. Company and department goals need the organisation-goal permission; an individual goal is the owner's or, for a manager, a goal of someone in their scope. */
export async function createGoal(s: ScopedSession, input: GoalInput): Promise<GoalView> {
  if (!GOAL_LEVELS.includes(input.level)) throw new ValidationError('errors.performance.goalLevel');
  if (!GOAL_UNITS.includes(input.unit)) throw new ValidationError('errors.performance.goalUnit');
  validateText(input.title, input.description);
  if (!isDate(input.dueDate)) throw new ValidationError('errors.performance.goalDate');
  if (!Number.isInteger(input.weight) || input.weight < 1 || input.weight > 100)
    throw new ValidationError('errors.performance.goalWeight');
  if (input.targetValue === input.startValue)
    throw new ValidationError('errors.performance.goalTarget');
  const today = await orgToday(s);
  const own = await ownPersonOrNull(s);

  let ownerPersonId: string | null;
  let departmentId: string | null = input.departmentId ?? null;
  let legalEntityId: string | null = null;
  let writer: GoalWriter | null = null;
  if (input.level === 'individual') {
    ownerPersonId = input.ownerPersonId ?? own?.personId ?? null;
    if (!ownerPersonId) throw new NotFoundError('errors.performance.noPerson');
    if (!hasPermission(s.actor, p['performance.goal.manage'])) throw new AccessDeniedError();
    writer = await goalWriter(s, ownerPersonId, own, today);
    if (!writer) {
      // Someone who may read the person's goals learns these are not theirs to set; others nothing.
      if (await inScope(s, ownerPersonId, p['performance.goal.read']))
        throw new AccessDeniedError('errors.performance.notGoalWriter');
      throw new NotFoundError('errors.performance.personNotFound');
    }
    const book = await seatBook(s, today);
    const seat = book.byPerson.get(ownerPersonId);
    departmentId = seat?.departmentId ?? null;
    legalEntityId = seat?.legalEntityId ?? null;
  } else {
    if (!hasPermission(s.actor, p['performance.goal.org.manage'])) throw new AccessDeniedError();
    ownerPersonId = input.ownerPersonId ?? null;
    if (ownerPersonId) {
      const [owner] = await s.tx
        .select({ id: people.id })
        .from(people)
        .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, ownerPersonId)));
      if (!owner) throw new NotFoundError('errors.performance.personNotFound');
    }
    if (input.level === 'department') {
      if (!departmentId) throw new ValidationError('errors.performance.goalDepartment');
      const [dept] = await s.tx
        .select({ id: departments.id })
        .from(departments)
        .where(and(eq(departments.orgId, s.actor.orgId), eq(departments.id, departmentId)));
      if (!dept) throw new NotFoundError('errors.performance.departmentNotFound');
    } else {
      departmentId = null;
    }
  }

  if (input.parentGoalId) {
    const parent = await loadGoal(s, input.parentGoalId);
    if (!ABOVE[input.level].includes(parent.level as GoalLevel) || parent.status !== 'active')
      throw new ValidationError('errors.performance.goalParent');
  }

  // A goal with no cycle named belongs to the cycle that covers today, if there is one.
  let cycleId = input.cycleId ?? null;
  if (!cycleId) {
    const [covering] = await s.tx
      .select({ id: performanceCycles.id })
      .from(performanceCycles)
      .where(
        and(
          eq(performanceCycles.orgId, s.actor.orgId),
          inArray(performanceCycles.status, ['draft', 'open', 'calibration']),
          lte(performanceCycles.periodStart, today),
          gte(performanceCycles.periodEnd, today),
        ),
      )
      .orderBy(desc(performanceCycles.periodEnd))
      .limit(1);
    cycleId = covering?.id ?? null;
  }
  const lock = await cycleLock(s, cycleId, today);
  if (lock.closed) throw new ConflictError('errors.performance.cycleClosed');
  // After the lock date a person does not add goals to their own cycle on their own say-so; their
  // manager or HR does, and says why.
  const lateAddition = lock.locked && input.level === 'individual';
  if (lateAddition && writer === 'person') throw new ConflictError('errors.performance.goalLocked');
  const why = (input.reason ?? '').trim();
  if (lateAddition && (why.length < 5 || why.length > 500))
    throw new ValidationError('errors.performance.additionReason');

  if (input.level === 'individual' && ownerPersonId) {
    const existing = await s.tx
      .select({ weight: performanceGoals.weight })
      .from(performanceGoals)
      .where(
        and(
          eq(performanceGoals.orgId, s.actor.orgId),
          eq(performanceGoals.ownerPersonId, ownerPersonId),
          eq(performanceGoals.status, 'active'),
          cycleId
            ? eq(performanceGoals.cycleId, cycleId)
            : sql`${performanceGoals.cycleId} is null`,
        ),
      );
    if (input.weight > weightLeft(existing.map((e) => e.weight)))
      throw new ValidationError('errors.performance.goalWeightOver');
  }

  const [row] = await s.tx
    .insert(performanceGoals)
    .values({
      orgId: s.actor.orgId,
      level: input.level,
      parentGoalId: input.parentGoalId ?? null,
      cycleId,
      title: input.title.trim(),
      description: input.description?.trim() || null,
      ownerPersonId,
      departmentId,
      legalEntityId,
      unit: input.unit,
      startValue: input.startValue,
      targetValue: input.targetValue,
      currentValue: input.startValue,
      weight: input.weight,
      dueDate: input.dueDate,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'performance.goal.create',
    entityType: AUDIT.goal,
    entityId: row!.id,
    after: {
      level: row!.level,
      title: row!.title,
      owner: ownerPersonId,
      weight: row!.weight,
      target: row!.targetValue.toString(),
    },
  });
  if (lateAddition) await recordLateAddition(s, row!, why, lock.name);
  return (await viewsOf(s, [row!]))[0]!;
}

/** Tells the owner of a goal about a change somebody else made after the lock date. */
async function tellOwner(
  s: ScopedSession,
  goal: PerformanceGoalRow,
  event: typeof performanceEvents.goalAddedAfterLock,
  cycle: string,
): Promise<void> {
  const login = goal.ownerPersonId ? await userOf(s, goal.ownerPersonId) : null;
  if (!login || login === s.actor.userId) return;
  await notify(s, {
    event,
    recipients: [login],
    vars: { cycle },
    link: { path: `/staff/performance/goals/${goal.id}` },
  });
}

/** A goal added after the lock date: its trail row (nothing before it), the audit entry, a word to the person. */
async function recordLateAddition(
  s: ScopedSession,
  goal: PerformanceGoalRow,
  why: string,
  cycle: string,
): Promise<void> {
  const added = patchToJson({
    title: goal.title,
    startValue: goal.startValue,
    targetValue: goal.targetValue,
    weight: goal.weight,
    dueDate: goal.dueDate,
  });
  const [change] = await s.tx
    .insert(performanceGoalChanges)
    .values({
      orgId: s.actor.orgId,
      goalId: goal.id,
      subjectPersonId: goal.ownerPersonId,
      patch: added,
      before: {},
      reason: why,
      status: 'approved',
      requestedBy: s.actor.userId!,
      decidedBy: s.actor.userId,
      decidedAt: clockNow(),
    })
    .returning();
  await s.audit({
    action: 'performance.goal.add_after_lock',
    entityType: AUDIT.goalChange,
    entityId: change!.id,
    after: added,
    metadata: { goalId: goal.id, reason: why },
  });
  await tellOwner(s, goal, performanceEvents.goalAddedAfterLock, cycle);
}

function applyFields(
  goal: PerformanceGoalRow,
  patch: GoalPatch,
): Partial<typeof performanceGoals.$inferInsert> {
  const set: Partial<typeof performanceGoals.$inferInsert> = {};
  if (patch.title !== undefined) set.title = patch.title.trim();
  if (patch.description !== undefined) set.description = patch.description?.trim() || null;
  if (patch.targetValue !== undefined) set.targetValue = patch.targetValue;
  if (patch.startValue !== undefined) set.startValue = patch.startValue;
  if (patch.weight !== undefined) set.weight = patch.weight;
  if (patch.dueDate !== undefined) set.dueDate = patch.dueDate;
  if (patch.status !== undefined) set.status = patch.status;
  if (set.targetValue !== undefined || set.startValue !== undefined) {
    const start = set.startValue ?? goal.startValue;
    const target = set.targetValue ?? goal.targetValue;
    set.progressPct = progressPercent(start as bigint, target as bigint, goal.currentValue);
  }
  return set;
}

function validatePatch(patch: GoalPatch, goal: PerformanceGoalRow): void {
  const keys = definedKeys(patch) as GoalField[];
  if (keys.length === 0 || keys.some((k) => !GOAL_FIELDS.includes(k)))
    throw new ValidationError('errors.performance.goalPatch');
  if (patch.title !== undefined) validateText(patch.title, undefined);
  if (patch.description) validateText(goal.title, patch.description);
  if (patch.dueDate !== undefined && !isDate(patch.dueDate))
    throw new ValidationError('errors.performance.goalDate');
  if (
    patch.weight !== undefined &&
    (!Number.isInteger(patch.weight) || patch.weight < 1 || patch.weight > 100)
  )
    throw new ValidationError('errors.performance.goalWeight');
  const start = patch.startValue ?? goal.startValue;
  const target = patch.targetValue ?? goal.targetValue;
  if (start === target) throw new ValidationError('errors.performance.goalTarget');
}

const snapshot = (
  goal: PerformanceGoalRow,
  fields: readonly string[],
): Record<string, string | number | null> => {
  const out: Record<string, string | number | null> = {};
  for (const f of fields) out[f] = asText((goal as Record<string, unknown>)[f]);
  return out;
};

const patchToJson = (patch: GoalPatch): Record<string, string | number | null> => {
  const out: Record<string, string | number | null> = {};
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) out[k] = asText(v);
  return out;
};

/** The weights of a person's active goals in a cycle never add up to more than 100, however they got there. */
async function assertWeightFits(
  s: ScopedSession,
  goal: PerformanceGoalRow,
  patch: GoalPatch,
): Promise<void> {
  if (goal.level !== 'individual' || !goal.ownerPersonId) return;
  if (patch.weight === undefined && patch.status !== 'active') return;
  if ((patch.status ?? goal.status) !== 'active') return;
  const others = await s.tx
    .select({ weight: performanceGoals.weight })
    .from(performanceGoals)
    .where(
      and(
        eq(performanceGoals.orgId, s.actor.orgId),
        eq(performanceGoals.ownerPersonId, goal.ownerPersonId),
        eq(performanceGoals.status, 'active'),
        ne(performanceGoals.id, goal.id),
        goal.cycleId
          ? eq(performanceGoals.cycleId, goal.cycleId)
          : sql`${performanceGoals.cycleId} is null`,
      ),
    );
  if ((patch.weight ?? goal.weight) > weightLeft(others.map((o) => o.weight)))
    throw new ValidationError('errors.performance.goalWeightOver');
}

/** Applies a stored patch (text values) to a goal, as the approval's handler does. */
export async function applyStoredPatch(
  s: ScopedSession,
  goalId: string,
  stored: Record<string, string | number | null>,
): Promise<void> {
  const goal = await loadGoal(s, goalId, true);
  const patch: GoalPatch = {};
  for (const [k, v] of Object.entries(stored)) {
    if (v === undefined) continue;
    switch (k as GoalField) {
      case 'title':
        patch.title = String(v);
        break;
      case 'description':
        patch.description = v === null ? null : String(v);
        break;
      case 'targetValue':
        patch.targetValue = BigInt(String(v));
        break;
      case 'startValue':
        patch.startValue = BigInt(String(v));
        break;
      case 'weight':
        patch.weight = Number(v);
        break;
      case 'dueDate':
        patch.dueDate = String(v);
        break;
      case 'status':
        patch.status = String(v) as 'active' | 'achieved' | 'dropped';
        break;
      default:
        break;
    }
  }
  validatePatch(patch, goal);
  await assertWeightFits(s, goal, patch);
  await s.tx
    .update(performanceGoals)
    .set({ ...applyFields(goal, patch), updatedBy: s.actor.userId })
    .where(eq(performanceGoals.id, goal.id));
}

export interface ChangeOutcome {
  /** True when the change took effect now; false when it waits for the manager's agreement. */
  applied: boolean;
  changeId: string | null;
  goal: GoalView;
}

/**
 * Changes a goal. Before its cycle's lock date (or with no cycle) the change applies at once. After
 * it, a change by the direct manager or HR applies at once (recorded as an approved change, and the
 * person is told); the person's own waits for the manager's agreement. Either way the change row keeps
 * what it was and what it became, with the reason.
 */
export async function updateGoal(
  s: ScopedSession,
  id: string,
  patch: GoalPatch,
  reason: string | null,
): Promise<ChangeOutcome> {
  const goal = await requireManage(s, id, true);
  if (goal.status !== 'active' && patch.status === undefined)
    throw new ConflictError('errors.performance.goalClosed');
  validatePatch(patch, goal);
  await assertWeightFits(s, goal, patch);
  const today = await orgToday(s);
  const lock = await cycleLock(s, goal.cycleId, today);
  if (lock.closed) throw new ConflictError('errors.performance.cycleClosed');
  const keys = definedKeys(patch);
  const before = snapshot(goal, keys);

  if (!lock.locked) {
    await s.tx
      .update(performanceGoals)
      .set({ ...applyFields(goal, patch), updatedBy: s.actor.userId })
      .where(eq(performanceGoals.id, goal.id));
    await s.audit({
      action: 'performance.goal.update',
      entityType: AUDIT.goal,
      entityId: goal.id,
      before,
      after: patchToJson(patch),
    });
    return { applied: true, changeId: null, goal: (await viewsOf(s, [await loadGoal(s, id)]))[0]! };
  }

  const why = (reason ?? '').trim();
  if (why.length < 5) throw new ValidationError('errors.performance.changeReason');
  const own = await ownPersonOrNull(s);
  // Who makes the change on their own word: for a person's goal their direct manager or HR; for a
  // company or department goal with an owner, the owner's direct manager.
  let by: 'manager' | 'hr' | null = null;
  if (goal.level === 'individual' && goal.ownerPersonId) {
    const writer = await goalWriter(s, goal.ownerPersonId, own, today);
    by = writer === 'manager' || writer === 'hr' ? writer : null;
  } else if (
    goal.ownerPersonId &&
    own &&
    (await seatBook(s, today)).byPerson.get(goal.ownerPersonId)?.managerPersonId === own.personId
  ) {
    by = 'manager';
  }
  const [change] = await s.tx
    .insert(performanceGoalChanges)
    .values({
      orgId: s.actor.orgId,
      goalId: goal.id,
      subjectPersonId: goal.ownerPersonId,
      patch: patchToJson(patch),
      before,
      reason: why,
      status: by ? 'approved' : 'pending',
      requestedBy: s.actor.userId!,
      decidedBy: by ? s.actor.userId : null,
      decidedAt: by ? clockNow() : null,
      decisionComment: by ? (by === 'hr' ? 'Made by HR' : 'Made by the manager') : null,
    })
    .returning();
  if (by) {
    await s.tx
      .update(performanceGoals)
      .set({ ...applyFields(goal, patch), updatedBy: s.actor.userId })
      .where(eq(performanceGoals.id, goal.id));
    await s.audit({
      action: `performance.goal.change_by_${by}`,
      entityType: AUDIT.goalChange,
      entityId: change!.id,
      before,
      after: patchToJson(patch),
      metadata: { goalId: goal.id, reason: why },
    });
    await tellOwner(s, goal, performanceEvents.goalChangedAfterLock, lock.name);
    return {
      applied: true,
      changeId: change!.id,
      goal: (await viewsOf(s, [await loadGoal(s, id)]))[0]!,
    };
  }
  await submitForApproval(
    s,
    {
      entityType: GOAL_CHANGE_ENTITY,
      entityId: change!.id,
      makerId: s.actor.userId!,
      title: 'Change to a goal after its lock date',
      facts: {
        ...(goal.ownerPersonId ? { subjectId: goal.ownerPersonId } : {}),
        ...(goal.departmentId ? { departmentId: goal.departmentId } : {}),
      },
    },
    { now: clockNow() },
  );
  await s.audit({
    action: 'performance.goal.change_requested',
    entityType: AUDIT.goalChange,
    entityId: change!.id,
    before,
    after: patchToJson(patch),
    metadata: { goalId: goal.id },
  });
  return { applied: false, changeId: change!.id, goal: (await viewsOf(s, [goal]))[0]! };
}

export interface CheckinInput {
  /** Where the measure stands now (whole units; paise for an amount). */
  value: bigint;
  confidence: GoalConfidence;
  note?: string | null | undefined;
}

/** Records a progress check-in (append-only) and brings the goal's progress up to date. */
export async function checkIn(
  s: ScopedSession,
  goalId: string,
  input: CheckinInput,
): Promise<GoalView> {
  if (!GOAL_CONFIDENCE.includes(input.confidence))
    throw new ValidationError('errors.performance.confidence');
  const note = input.note?.trim() || null;
  if (note && note.length > 1000) throw new ValidationError('errors.performance.checkinNote');
  const goal = await requireManage(s, goalId, true);
  if (goal.status !== 'active') throw new ConflictError('errors.performance.goalClosed');
  const today = await orgToday(s);
  const pct = progressPercent(goal.startValue, goal.targetValue, input.value);
  await s.tx.insert(performanceGoalCheckins).values({
    orgId: s.actor.orgId,
    goalId: goal.id,
    value: input.value,
    progressPct: pct,
    confidence: input.confidence,
    note,
    checkedOn: today,
    authorUserId: s.actor.userId!,
  });
  await s.tx
    .update(performanceGoals)
    .set({
      currentValue: input.value,
      progressPct: pct,
      confidence: input.confidence,
      lastCheckinOn: today,
      updatedBy: s.actor.userId,
    })
    .where(eq(performanceGoals.id, goal.id));
  await s.audit({
    action: 'performance.goal.checkin',
    entityType: AUDIT.checkin,
    entityId: goal.id,
    after: { value: input.value.toString(), progressPct: pct, confidence: input.confidence },
  });
  return (await viewsOf(s, [await loadGoal(s, goalId)]))[0]!;
}

export interface CheckinView {
  id: string;
  value: string;
  progressPct: number;
  confidence: GoalConfidence;
  note: string | null;
  checkedOn: string;
  authorName: string | null;
}

export interface GoalChangeView {
  id: string;
  goalId: string;
  goalTitle: string;
  status: string;
  patch: Record<string, string | number | null>;
  before: Record<string, string | number | null>;
  reason: string;
  requestedByName: string | null;
  createdAt: string;
  decidedAt: string | null;
  decisionComment: string | null;
  /** The row records a goal added after the lock date, not a change to one. */
  added: boolean;
  /** The approval request that decides it (for the approvals screen). */
  requestId: string | null;
}

export interface GoalDetail {
  goal: GoalView;
  checkins: CheckinView[];
  changes: GoalChangeView[];
  /** The goals aligned to this one that the viewer may see. */
  children: GoalView[];
  parent: GoalView | null;
}

async function changeViews(
  s: ScopedSession,
  goalId: string | null,
  changeId?: string,
): Promise<GoalChangeView[]> {
  const rows = await s.tx
    .select({ change: performanceGoalChanges, goalTitle: performanceGoals.title })
    .from(performanceGoalChanges)
    .innerJoin(performanceGoals, eq(performanceGoals.id, performanceGoalChanges.goalId))
    .where(
      and(
        eq(performanceGoalChanges.orgId, s.actor.orgId),
        goalId ? eq(performanceGoalChanges.goalId, goalId) : undefined,
        changeId ? eq(performanceGoalChanges.id, changeId) : undefined,
      ),
    )
    .orderBy(desc(performanceGoalChanges.createdAt));
  if (rows.length === 0) return [];
  const requests = await s.tx
    .select({
      id: approvalRequests.id,
      entityId: approvalRequests.entityId,
      makerId: approvalRequests.makerId,
    })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, GOAL_CHANGE_ENTITY),
        inArray(
          approvalRequests.entityId,
          rows.map((r) => r.change.id),
        ),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt));
  const requestOf = new Map<string, string>();
  for (const r of requests) if (!requestOf.has(r.entityId)) requestOf.set(r.entityId, r.id);
  const authorIds = [...new Set(rows.map((r) => r.change.requestedBy))];
  const authors = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, authorIds)));
  const nameOf = new Map(authors.map((a) => [a.id, a.name]));
  return rows.map(({ change, goalTitle }) => ({
    id: change.id,
    goalId: change.goalId,
    goalTitle,
    status: change.status,
    patch: change.patch,
    before: change.before,
    reason: change.reason,
    requestedByName: nameOf.get(change.requestedBy) ?? null,
    createdAt: change.createdAt.toISOString(),
    decidedAt: change.decidedAt ? change.decidedAt.toISOString() : null,
    decisionComment: change.decisionComment,
    added: Object.keys(change.before).length === 0,
    requestId: requestOf.get(change.id) ?? null,
  }));
}

/** One goal with its check-ins, its changes and what is aligned to it. */
export async function getGoal(s: ScopedSession, id: string): Promise<GoalDetail> {
  const goal = await requireRead(s, id);
  const checkRows = await s.tx
    .select({ c: performanceGoalCheckins, author: users.name })
    .from(performanceGoalCheckins)
    .leftJoin(users, eq(users.id, performanceGoalCheckins.authorUserId))
    .where(
      and(eq(performanceGoalCheckins.orgId, s.actor.orgId), eq(performanceGoalCheckins.goalId, id)),
    )
    .orderBy(desc(performanceGoalCheckins.createdAt));
  const view = (await viewsOf(s, [goal]))[0]!;
  const parentRow = goal.parentGoalId ? await loadGoal(s, goal.parentGoalId) : null;
  const childRows = await s.tx
    .select()
    .from(performanceGoals)
    .where(and(eq(performanceGoals.orgId, s.actor.orgId), eq(performanceGoals.parentGoalId, id)));
  const readable: PerformanceGoalRow[] = [];
  for (const child of childRows) if (await canRead(s, child)) readable.push(child);
  return {
    goal: view,
    checkins: checkRows.map(({ c, author }) => ({
      id: c.id,
      value: c.value.toString(),
      progressPct: c.progressPct,
      confidence: c.confidence as GoalConfidence,
      note: c.note,
      checkedOn: c.checkedOn,
      authorName: author ?? null,
    })),
    changes: await changeViews(s, id),
    children: await viewsOf(s, readable),
    parent: parentRow ? (await viewsOf(s, [parentRow]))[0]! : null,
  };
}

/** A goal change by its id, for whoever may decide it (or made it, or may read the goal). */
export async function getGoalChange(s: ScopedSession, changeId: string): Promise<GoalChangeView> {
  const [row] = await s.tx
    .select({ goalId: performanceGoalChanges.goalId })
    .from(performanceGoalChanges)
    .where(
      and(eq(performanceGoalChanges.orgId, s.actor.orgId), eq(performanceGoalChanges.id, changeId)),
    );
  if (!row) throw new NotFoundError('errors.performance.goalNotFound');
  await requireRead(s, row.goalId);
  const [view] = await changeViews(s, null, changeId);
  if (!view) throw new NotFoundError('errors.performance.goalNotFound');
  return view;
}

export interface AlignmentNode {
  goal: GoalView;
  children: AlignmentNode[];
  /** Weighted progress of the goals aligned below (whole percent), or null when none. */
  rollupPct: number | null;
}

/**
 * The alignment view: company goals at the root, department goals under them, individual goals
 * (those the viewer may read) at the leaves. A goal whose parent is not visible or not set stands
 * at the root of its own level.
 */
export async function alignmentTree(
  s: ScopedSession,
  input: { cycleId?: string | undefined } = {},
): Promise<AlignmentNode[]> {
  if (!hasPermission(s.actor, p['performance.goal.read'])) throw new AccessDeniedError();
  const company = await listGoals(s, { view: 'company', cycleId: input.cycleId });
  const condition = await personCondition(s, p['performance.goal.read']);
  const rows = await s.tx
    .select({ goal: performanceGoals })
    .from(performanceGoals)
    .innerJoin(people, eq(people.id, performanceGoals.ownerPersonId))
    .where(
      and(
        eq(performanceGoals.orgId, s.actor.orgId),
        eq(performanceGoals.level, 'individual'),
        condition,
        input.cycleId ? eq(performanceGoals.cycleId, input.cycleId) : undefined,
      ),
    );
  const individual = await viewsOf(
    s,
    rows.map((r) => r.goal),
  );
  const all = [...company, ...individual].filter((g) => g.status !== 'dropped');
  const nodes = new Map<string, AlignmentNode>(
    all.map((g) => [g.id, { goal: g, children: [], rollupPct: null }]),
  );
  const roots: AlignmentNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.goal.parentGoalId ? nodes.get(node.goal.parentGoalId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const roll = (node: AlignmentNode): number | null => {
    if (node.children.length === 0) return null;
    let weight = 0;
    let done = 0;
    for (const child of node.children) {
      const pct = roll(child) ?? child.goal.progressPct;
      weight += child.goal.weight;
      done += child.goal.weight * pct;
    }
    node.rollupPct = weight === 0 ? null : Math.floor(done / weight);
    return node.rollupPct;
  };
  // The same order every time, whatever the database returned first.
  for (const node of nodes.values())
    node.children.sort((a, b) => a.goal.title.localeCompare(b.goal.title));
  for (const root of roots) roll(root);
  const rank = { company: 0, department: 1, individual: 2 } as const;
  roots.sort(
    (a, b) => rank[a.goal.level] - rank[b.goal.level] || a.goal.title.localeCompare(b.goal.title),
  );
  return roots;
}

/** Goals a person's reviewer reads for a cycle: the person's own active and achieved goals. */
export async function goalsOfPerson(
  s: ScopedSession,
  personId: string,
  cycleId?: string,
): Promise<GoalView[]> {
  const rows = await s.tx
    .select()
    .from(performanceGoals)
    .where(
      and(
        eq(performanceGoals.orgId, s.actor.orgId),
        eq(performanceGoals.ownerPersonId, personId),
        or(eq(performanceGoals.status, 'active'), eq(performanceGoals.status, 'achieved')),
        cycleId ? eq(performanceGoals.cycleId, cycleId) : undefined,
      ),
    )
    .orderBy(desc(performanceGoals.weight), asc(performanceGoals.title));
  return viewsOf(s, rows);
}
