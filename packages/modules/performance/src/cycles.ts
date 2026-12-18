import { and, asc, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  departments,
  grades,
  legalEntities,
  performanceCycles,
  performanceReviews,
  performanceTemplates,
  people,
  type PerformanceCycleRow,
  type PerformanceReviewRow,
  type PerformanceTemplateRow,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  hasPermission,
  notify,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT, type CycleStage, type CycleStatus } from './constants';
import { now as clockNow } from './clock';
import { orgToday, ownPersonOrNull, personNames, seatBook, userOf } from './context';
import { performanceEvents } from './events';
import { performancePermissions as p } from './permissions';
import {
  DEFAULT_QUESTIONS,
  DEFAULT_RATING_SCALE,
  EMPTY_FILTER,
  currentStage,
  matchesFilter,
  pickTemplate,
  questionProblems,
  scaleProblems,
  type PopulationFilter,
  type RatingStep,
  type TemplateQuestion,
} from './pure';

/*
 * Review cycles: set-up (dates, population filter, a template per grade), opening (the population
 * and each person's manager are fixed as of the cut-off date), changes to the population after that
 * (joiners added and leavers excluded explicitly, each with a reason), the move to calibration and
 * the close. Releasing the results is in `release.ts`.
 */

export interface TemplateView {
  id: string;
  name: string;
  gradeIds: string[];
  questions: TemplateQuestion[];
  ratingScale: RatingStep[];
  peersNamed: boolean;
  anonymousMin: number;
  peersMin: number;
  peersMax: number;
}

export interface CycleProgress {
  people: number;
  excluded: number;
  selfSubmitted: number;
  managerSubmitted: number;
  released: number;
  acknowledged: number;
  withoutManager: number;
}

export interface CycleView {
  id: string;
  name: string;
  status: CycleStatus;
  periodStart: string;
  periodEnd: string;
  cutoffDate: string;
  goalLockDate: string;
  selfDueOn: string;
  peerDueOn: string;
  managerDueOn: string;
  calibrationDueOn: string;
  plannedReleaseOn: string;
  reminderDays: number;
  populationFilter: PopulationFilter;
  openedAt: string | null;
  releasedAt: string | null;
  /** The stage the dates say is current (meaningful while open or in calibration). */
  stage: CycleStage;
  templates: TemplateView[];
  progress: CycleProgress | null;
}

const templateView = (t: PerformanceTemplateRow): TemplateView => ({
  id: t.id,
  name: t.name,
  gradeIds: t.gradeIds,
  questions: t.questions,
  ratingScale: t.ratingScale,
  peersNamed: t.peersNamed,
  anonymousMin: t.anonymousMin,
  peersMin: t.peersMin,
  peersMax: t.peersMax,
});

const isDate = (v: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

export function requireCycleManage(s: ScopedSession): void {
  if (!hasPermission(s.actor, p['performance.cycle.manage'])) throw new AccessDeniedError();
}

export async function loadCycle(
  s: ScopedSession,
  id: string,
  lock = false,
): Promise<PerformanceCycleRow> {
  const where = and(eq(performanceCycles.orgId, s.actor.orgId), eq(performanceCycles.id, id));
  const [row] = lock
    ? await s.tx.select().from(performanceCycles).where(where).for('update')
    : await s.tx.select().from(performanceCycles).where(where);
  if (!row) throw new NotFoundError('errors.performance.cycleNotFound');
  return row;
}

async function progressOf(s: ScopedSession, cycleId: string): Promise<CycleProgress> {
  const [row] = await s.tx
    .select({
      people: sql<number>`count(*) filter (where ${performanceReviews.state} = 'active')::int`,
      excluded: sql<number>`count(*) filter (where ${performanceReviews.state} = 'excluded')::int`,
      selfSubmitted: sql<number>`count(*) filter (where ${performanceReviews.state} = 'active' and ${performanceReviews.selfSubmittedAt} is not null)::int`,
      managerSubmitted: sql<number>`count(*) filter (where ${performanceReviews.state} = 'active' and ${performanceReviews.managerSubmittedAt} is not null)::int`,
      released: sql<number>`count(*) filter (where ${performanceReviews.releasedAt} is not null)::int`,
      acknowledged: sql<number>`count(*) filter (where ${performanceReviews.acknowledgedAt} is not null)::int`,
      withoutManager: sql<number>`count(*) filter (where ${performanceReviews.state} = 'active' and ${performanceReviews.managerPersonId} is null)::int`,
    })
    .from(performanceReviews)
    .where(
      and(eq(performanceReviews.orgId, s.actor.orgId), eq(performanceReviews.cycleId, cycleId)),
    );
  return {
    people: row?.people ?? 0,
    excluded: row?.excluded ?? 0,
    selfSubmitted: row?.selfSubmitted ?? 0,
    managerSubmitted: row?.managerSubmitted ?? 0,
    released: row?.released ?? 0,
    acknowledged: row?.acknowledged ?? 0,
    withoutManager: row?.withoutManager ?? 0,
  };
}

async function viewOf(
  s: ScopedSession,
  cycle: PerformanceCycleRow,
  withProgress: boolean,
): Promise<CycleView> {
  const templates = await s.tx
    .select()
    .from(performanceTemplates)
    .where(
      and(
        eq(performanceTemplates.orgId, s.actor.orgId),
        eq(performanceTemplates.cycleId, cycle.id),
      ),
    )
    .orderBy(asc(performanceTemplates.name));
  const today = await orgToday(s);
  return {
    id: cycle.id,
    name: cycle.name,
    status: cycle.status as CycleStatus,
    periodStart: cycle.periodStart,
    periodEnd: cycle.periodEnd,
    cutoffDate: cycle.cutoffDate,
    goalLockDate: cycle.goalLockDate,
    selfDueOn: cycle.selfDueOn,
    peerDueOn: cycle.peerDueOn,
    managerDueOn: cycle.managerDueOn,
    calibrationDueOn: cycle.calibrationDueOn,
    plannedReleaseOn: cycle.plannedReleaseOn,
    reminderDays: cycle.reminderDays,
    populationFilter: cycle.populationFilter,
    openedAt: cycle.openedAt ? cycle.openedAt.toISOString() : null,
    releasedAt: cycle.releasedAt ? cycle.releasedAt.toISOString() : null,
    stage: currentStage(cycle, today),
    templates: templates.map(templateView),
    progress: withProgress && cycle.status !== 'draft' ? await progressOf(s, cycle.id) : null,
  };
}

/** Cycles, newest first (HR with the cycle read permission). */
export async function listCycles(s: ScopedSession): Promise<CycleView[]> {
  if (!hasPermission(s.actor, p['performance.cycle.read'])) throw new AccessDeniedError();
  const rows = await s.tx
    .select()
    .from(performanceCycles)
    .where(eq(performanceCycles.orgId, s.actor.orgId))
    .orderBy(desc(performanceCycles.periodEnd), asc(performanceCycles.name));
  const out: CycleView[] = [];
  for (const row of rows) out.push(await viewOf(s, row, true));
  return out;
}

export async function getCycle(s: ScopedSession, id: string): Promise<CycleView> {
  if (!hasPermission(s.actor, p['performance.cycle.read'])) throw new AccessDeniedError();
  return viewOf(s, await loadCycle(s, id), true);
}

export interface CycleInput {
  name: string;
  periodStart: string;
  periodEnd: string;
  cutoffDate: string;
  goalLockDate: string;
  selfDueOn: string;
  peerDueOn: string;
  managerDueOn: string;
  calibrationDueOn: string;
  plannedReleaseOn: string;
  reminderDays: number;
  populationFilter?: PopulationFilter | undefined;
}

function validateCycle(input: CycleInput): void {
  const name = input.name.trim();
  if (name.length < 3 || name.length > 120)
    throw new ValidationError('errors.performance.cycleName');
  const dates = [
    input.periodStart,
    input.periodEnd,
    input.cutoffDate,
    input.goalLockDate,
    input.selfDueOn,
    input.peerDueOn,
    input.managerDueOn,
    input.calibrationDueOn,
    input.plannedReleaseOn,
  ];
  if (!dates.every(isDate)) throw new ValidationError('errors.performance.cycleDates');
  if (input.periodEnd < input.periodStart)
    throw new ValidationError('errors.performance.cyclePeriod');
  if (!(
    input.selfDueOn <= input.peerDueOn &&
    input.peerDueOn <= input.managerDueOn &&
    input.managerDueOn <= input.calibrationDueOn &&
    input.calibrationDueOn <= input.plannedReleaseOn
  ))
    throw new ValidationError('errors.performance.cycleStages');
  if (!Number.isInteger(input.reminderDays) || input.reminderDays < 0 || input.reminderDays > 30)
    throw new ValidationError('errors.performance.cycleReminder');
}

/** Creates a draft cycle with a starter template (questions and scale are data, edited in the set-up). */
export async function createCycle(s: ScopedSession, input: CycleInput): Promise<CycleView> {
  requireCycleManage(s);
  validateCycle(input);
  const [dup] = await s.tx
    .select({ id: performanceCycles.id })
    .from(performanceCycles)
    .where(
      and(
        eq(performanceCycles.orgId, s.actor.orgId),
        eq(performanceCycles.name, input.name.trim()),
      ),
    );
  if (dup) throw new ConflictError('errors.performance.cycleNameTaken');
  const [row] = await s.tx
    .insert(performanceCycles)
    .values({
      orgId: s.actor.orgId,
      name: input.name.trim(),
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      cutoffDate: input.cutoffDate,
      goalLockDate: input.goalLockDate,
      selfDueOn: input.selfDueOn,
      peerDueOn: input.peerDueOn,
      managerDueOn: input.managerDueOn,
      calibrationDueOn: input.calibrationDueOn,
      plannedReleaseOn: input.plannedReleaseOn,
      reminderDays: input.reminderDays,
      populationFilter: input.populationFilter ?? EMPTY_FILTER,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.tx.insert(performanceTemplates).values({
    orgId: s.actor.orgId,
    cycleId: row!.id,
    name: 'Everyone',
    gradeIds: [],
    questions: DEFAULT_QUESTIONS,
    ratingScale: DEFAULT_RATING_SCALE,
    peersMin: 3,
    createdBy: s.actor.userId,
    updatedBy: s.actor.userId,
  });
  await s.audit({
    action: 'performance.cycle.create',
    entityType: AUDIT.cycle,
    entityId: row!.id,
    after: { name: row!.name, cutoff: row!.cutoffDate },
  });
  return viewOf(s, row!, false);
}

/** Changes a draft cycle in full; an open one keeps its population and cut-off but its stage dates and reminders may move. */
export async function updateCycle(
  s: ScopedSession,
  id: string,
  input: CycleInput,
): Promise<CycleView> {
  requireCycleManage(s);
  validateCycle(input);
  const cycle = await loadCycle(s, id, true);
  if (cycle.status === 'released' || cycle.status === 'closed')
    throw new ConflictError('errors.performance.cycleReleased');
  const stageDates = {
    goalLockDate: input.goalLockDate,
    selfDueOn: input.selfDueOn,
    peerDueOn: input.peerDueOn,
    managerDueOn: input.managerDueOn,
    calibrationDueOn: input.calibrationDueOn,
    plannedReleaseOn: input.plannedReleaseOn,
    reminderDays: input.reminderDays,
  };
  if (cycle.status === 'draft') {
    const [taken] = await s.tx
      .select({ id: performanceCycles.id })
      .from(performanceCycles)
      .where(
        and(
          eq(performanceCycles.orgId, s.actor.orgId),
          eq(performanceCycles.name, input.name.trim()),
          sql`${performanceCycles.id} <> ${id}::uuid`,
        ),
      );
    if (taken) throw new ConflictError('errors.performance.cycleNameTaken');
    await s.tx
      .update(performanceCycles)
      .set({
        name: input.name.trim(),
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        cutoffDate: input.cutoffDate,
        populationFilter: input.populationFilter ?? EMPTY_FILTER,
        ...stageDates,
        updatedBy: s.actor.userId,
      })
      .where(eq(performanceCycles.id, id));
  } else {
    await s.tx
      .update(performanceCycles)
      .set({ ...stageDates, updatedBy: s.actor.userId })
      .where(eq(performanceCycles.id, id));
  }
  await s.audit({
    action: 'performance.cycle.update',
    entityType: AUDIT.cycle,
    entityId: id,
    before: { status: cycle.status, selfDueOn: cycle.selfDueOn, managerDueOn: cycle.managerDueOn },
    after: { selfDueOn: input.selfDueOn, managerDueOn: input.managerDueOn },
  });
  return viewOf(s, await loadCycle(s, id), true);
}

export interface TemplateInput {
  id?: string | undefined;
  name: string;
  gradeIds: string[];
  questions: TemplateQuestion[];
  ratingScale: RatingStep[];
  peersNamed: boolean;
  anonymousMin: number;
  peersMin: number;
  peersMax: number;
}

/** Saves a template of a draft cycle (one per grade group; the one with no grades is the default). */
export async function saveTemplate(
  s: ScopedSession,
  cycleId: string,
  input: TemplateInput,
): Promise<TemplateView> {
  requireCycleManage(s);
  const cycle = await loadCycle(s, cycleId, true);
  if (cycle.status !== 'draft') throw new ConflictError('errors.performance.templateFrozen');
  const name = input.name.trim();
  if (name.length < 2 || name.length > 80)
    throw new ValidationError('errors.performance.templateName');
  const problems = [...scaleProblems(input.ratingScale), ...questionProblems(input.questions)];
  if (problems.length > 0) throw new ValidationError(`errors.performance.template.${problems[0]}`);
  if (
    !Number.isInteger(input.peersMin) ||
    !Number.isInteger(input.peersMax) ||
    input.peersMin < 0 ||
    input.peersMax < input.peersMin ||
    input.peersMax > 10 ||
    !Number.isInteger(input.anonymousMin) ||
    input.anonymousMin < 2 ||
    input.anonymousMin > 10
  )
    throw new ValidationError('errors.performance.templatePeers');
  const others = await s.tx
    .select()
    .from(performanceTemplates)
    .where(
      and(eq(performanceTemplates.orgId, s.actor.orgId), eq(performanceTemplates.cycleId, cycleId)),
    );
  const rest = others.filter((t) => t.id !== input.id);
  if (rest.some((t) => t.name === name))
    throw new ConflictError('errors.performance.templateNameTaken');
  const taken = new Set(rest.flatMap((t) => t.gradeIds));
  if (input.gradeIds.some((g) => taken.has(g)))
    throw new ConflictError('errors.performance.templateGradeTaken');
  if (input.gradeIds.length === 0 && rest.some((t) => t.gradeIds.length === 0))
    throw new ConflictError('errors.performance.templateDefaultTaken');
  const values = {
    name,
    gradeIds: input.gradeIds,
    questions: input.questions,
    ratingScale: input.ratingScale,
    peersNamed: input.peersNamed,
    anonymousMin: input.anonymousMin,
    peersMin: input.peersMin,
    peersMax: input.peersMax,
    updatedBy: s.actor.userId,
  };
  let saved: PerformanceTemplateRow | undefined;
  if (input.id) {
    if (!others.some((t) => t.id === input.id))
      throw new NotFoundError('errors.performance.templateNotFound');
    const [updated] = await s.tx
      .update(performanceTemplates)
      .set(values)
      .where(eq(performanceTemplates.id, input.id))
      .returning();
    saved = updated;
  } else {
    const [inserted] = await s.tx
      .insert(performanceTemplates)
      .values({ ...values, orgId: s.actor.orgId, cycleId, createdBy: s.actor.userId })
      .returning();
    saved = inserted;
  }
  const row = saved!;
  await s.audit({
    action: input.id ? 'performance.template.update' : 'performance.template.create',
    entityType: AUDIT.template,
    entityId: row.id,
    after: { name, grades: input.gradeIds.length, peersNamed: input.peersNamed },
  });
  return templateView(row);
}

export async function deleteTemplate(s: ScopedSession, templateId: string): Promise<void> {
  requireCycleManage(s);
  const [t] = await s.tx
    .select()
    .from(performanceTemplates)
    .where(
      and(eq(performanceTemplates.orgId, s.actor.orgId), eq(performanceTemplates.id, templateId)),
    );
  if (!t) throw new NotFoundError('errors.performance.templateNotFound');
  const cycle = await loadCycle(s, t.cycleId, true);
  if (cycle.status !== 'draft') throw new ConflictError('errors.performance.templateFrozen');
  await s.tx.delete(performanceTemplates).where(eq(performanceTemplates.id, templateId));
  await s.audit({
    action: 'performance.template.delete',
    entityType: AUDIT.template,
    entityId: templateId,
    before: { name: t.name },
  });
}

export interface PopulationRow {
  personId: string;
  name: string;
  departmentName: string | null;
  gradeLabel: string | null;
  managerName: string | null;
  hasManager: boolean;
  templateName: string | null;
}

/** Who a cycle would take: everyone with a seat on the cut-off date that matches the filter. */
export async function previewPopulation(
  s: ScopedSession,
  input: { cutoffDate: string; filter: PopulationFilter; cycleId?: string | undefined },
): Promise<{
  count: number;
  withoutManager: number;
  withoutTemplate: number;
  rows: PopulationRow[];
}> {
  requireCycleManage(s);
  if (!isDate(input.cutoffDate)) throw new ValidationError('errors.performance.cycleDates');
  const book = await seatBook(s, input.cutoffDate);
  const templates = input.cycleId
    ? await s.tx
        .select()
        .from(performanceTemplates)
        .where(
          and(
            eq(performanceTemplates.orgId, s.actor.orgId),
            eq(performanceTemplates.cycleId, input.cycleId),
          ),
        )
    : [];
  const matched = [...book.byPerson.entries()].filter(([, seat]) =>
    matchesFilter(input.filter, seat),
  );
  const names = await personNames(s, [
    ...matched.map(([id]) => id),
    ...matched.map(([, seat]) => seat.managerPersonId),
  ]);
  const deptRows = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.orgId, s.actor.orgId));
  const gradeRows = await s.tx
    .select({ id: grades.id, label: grades.label })
    .from(grades)
    .where(eq(grades.orgId, s.actor.orgId));
  const dept = new Map(deptRows.map((d) => [d.id, d.name]));
  const grade = new Map(gradeRows.map((g) => [g.id, g.label]));
  const rows: PopulationRow[] = matched
    .map(([personId, seat]) => ({
      personId,
      name: names.get(personId) ?? '',
      departmentName: dept.get(seat.departmentId) ?? null,
      gradeLabel: grade.get(seat.gradeId) ?? null,
      managerName: seat.managerPersonId ? (names.get(seat.managerPersonId) ?? null) : null,
      hasManager: seat.managerPersonId !== null,
      templateName: input.cycleId ? (pickTemplate(templates, seat.gradeId)?.name ?? null) : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    count: rows.length,
    withoutManager: rows.filter((r) => !r.hasManager).length,
    withoutTemplate: input.cycleId ? rows.filter((r) => r.templateName === null).length : 0,
    rows: rows.slice(0, 200),
  };
}

/**
 * Opens a draft cycle: fixes the population as of the cut-off date (each person's department,
 * grade, entity and manager on that day), picks each person's template by grade and tells everyone.
 * From here the templates do not change.
 */
export async function openCycle(s: ScopedSession, id: string): Promise<CycleView> {
  requireCycleManage(s);
  const cycle = await loadCycle(s, id, true);
  if (cycle.status !== 'draft') throw new ConflictError('errors.performance.cycleNotDraft');
  const templates = await s.tx
    .select()
    .from(performanceTemplates)
    .where(
      and(eq(performanceTemplates.orgId, s.actor.orgId), eq(performanceTemplates.cycleId, id)),
    );
  if (templates.length === 0) throw new ValidationError('errors.performance.noTemplate');
  const book = await seatBook(s, cycle.cutoffDate);
  const matched = [...book.byPerson.entries()].filter(([, seat]) =>
    matchesFilter(cycle.populationFilter, seat),
  );
  if (matched.length === 0) throw new ValidationError('errors.performance.emptyPopulation');
  const missing = matched.filter(([, seat]) => !pickTemplate(templates, seat.gradeId));
  if (missing.length > 0) throw new ValidationError('errors.performance.noTemplateForGrade');
  await s.tx.insert(performanceReviews).values(
    matched.map(([personId, seat]) => ({
      orgId: s.actor.orgId,
      cycleId: id,
      personId,
      templateId: pickTemplate(templates, seat.gradeId)!.id,
      managerPersonId: seat.managerPersonId,
      departmentId: seat.departmentId,
      legalEntityId: seat.legalEntityId,
      gradeId: seat.gradeId,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })),
  );
  await s.tx
    .update(performanceCycles)
    .set({
      status: 'open',
      openedAt: clockNow(),
      openedBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .where(eq(performanceCycles.id, id));
  await s.audit({
    action: 'performance.cycle.open',
    entityType: AUDIT.cycle,
    entityId: id,
    after: { people: matched.length, cutoff: cycle.cutoffDate },
  });
  const ids = matched.map(([personId]) => personId);
  const users = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, ids)));
  await notify(s, {
    event: performanceEvents.cycleOpened,
    recipients: users.map((u) => u.userId).filter((u): u is string => !!u),
    vars: { cycle: cycle.name },
    link: { path: '/staff/performance/reviews/mine' },
  });
  return viewOf(s, await loadCycle(s, id), true);
}

/** Open → calibration: managers' input is closed; HR calibrates. */
export async function startCalibration(s: ScopedSession, id: string): Promise<CycleView> {
  requireCycleManage(s);
  const cycle = await loadCycle(s, id, true);
  if (cycle.status !== 'open') throw new ConflictError('errors.performance.cycleNotOpen');
  await s.tx
    .update(performanceCycles)
    .set({ status: 'calibration', updatedBy: s.actor.userId })
    .where(eq(performanceCycles.id, id));
  await s.audit({
    action: 'performance.cycle.calibration',
    entityType: AUDIT.cycle,
    entityId: id,
    before: { status: 'open' },
    after: { status: 'calibration' },
  });
  return viewOf(s, await loadCycle(s, id), true);
}

/** Released → closed. */
export async function closeCycle(s: ScopedSession, id: string): Promise<CycleView> {
  requireCycleManage(s);
  const cycle = await loadCycle(s, id, true);
  if (cycle.status !== 'released') throw new ConflictError('errors.performance.cycleNotReleased');
  await s.tx
    .update(performanceCycles)
    .set({ status: 'closed', closedAt: clockNow(), updatedBy: s.actor.userId })
    .where(eq(performanceCycles.id, id));
  await s.audit({
    action: 'performance.cycle.close',
    entityType: AUDIT.cycle,
    entityId: id,
    before: { status: 'released' },
    after: { status: 'closed' },
  });
  return viewOf(s, await loadCycle(s, id), true);
}

export interface PopulationDrift {
  /** In the cycle and active, but with no seat today (they left). */
  leavers: { reviewId: string; personId: string; name: string }[];
  /** With a seat today that matches the filter, but not in the cycle (joined after the cut-off). */
  joiners: { personId: string; name: string; departmentName: string | null }[];
}

/** What changed in the population since the cut-off: for HR to add or exclude one by one, with a reason. */
export async function populationDrift(s: ScopedSession, id: string): Promise<PopulationDrift> {
  requireCycleManage(s);
  const cycle = await loadCycle(s, id);
  if (cycle.status === 'draft') return { leavers: [], joiners: [] };
  const today = await orgToday(s);
  const book = await seatBook(s, today);
  const reviews = await s.tx
    .select()
    .from(performanceReviews)
    .where(and(eq(performanceReviews.orgId, s.actor.orgId), eq(performanceReviews.cycleId, id)));
  const inCycle = new Set(reviews.map((r) => r.personId));
  const leaverRows = reviews.filter((r) => r.state === 'active' && !book.byPerson.has(r.personId));
  const joinerEntries = [...book.byPerson.entries()].filter(
    ([personId, seat]) => !inCycle.has(personId) && matchesFilter(cycle.populationFilter, seat),
  );
  const names = await personNames(s, [
    ...leaverRows.map((r) => r.personId),
    ...joinerEntries.map(([id2]) => id2),
  ]);
  const deptRows = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.orgId, s.actor.orgId));
  const dept = new Map(deptRows.map((d) => [d.id, d.name]));
  return {
    leavers: leaverRows.map((r) => ({
      reviewId: r.id,
      personId: r.personId,
      name: names.get(r.personId) ?? '',
    })),
    joiners: joinerEntries
      .map(([personId, seat]) => ({
        personId,
        name: names.get(personId) ?? '',
        departmentName: dept.get(seat.departmentId) ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

function reasonOf(reason: string): string {
  const r = reason.trim();
  if (r.length < 5 || r.length > 500) throw new ValidationError('errors.performance.reason');
  return r;
}

/** Adds someone who joined after the cut-off to an open cycle, with a reason. Their manager is the one today. */
export async function addPerson(
  s: ScopedSession,
  cycleId: string,
  personId: string,
  reason: string,
): Promise<void> {
  requireCycleManage(s);
  const why = reasonOf(reason);
  const cycle = await loadCycle(s, cycleId, true);
  if (cycle.status !== 'open' && cycle.status !== 'calibration')
    throw new ConflictError('errors.performance.cycleNotOpen');
  const [existing] = await s.tx
    .select({ id: performanceReviews.id })
    .from(performanceReviews)
    .where(and(eq(performanceReviews.cycleId, cycleId), eq(performanceReviews.personId, personId)));
  if (existing) throw new ConflictError('errors.performance.alreadyInCycle');
  const today = await orgToday(s);
  const book = await seatBook(s, today);
  const seat = book.byPerson.get(personId);
  if (!seat) throw new NotFoundError('errors.performance.personNotFound');
  const templates = await s.tx
    .select()
    .from(performanceTemplates)
    .where(
      and(eq(performanceTemplates.orgId, s.actor.orgId), eq(performanceTemplates.cycleId, cycleId)),
    );
  const template = pickTemplate(templates, seat.gradeId);
  if (!template) throw new ValidationError('errors.performance.noTemplateForGrade');
  const [row] = await s.tx
    .insert(performanceReviews)
    .values({
      orgId: s.actor.orgId,
      cycleId,
      personId,
      templateId: template.id,
      managerPersonId: seat.managerPersonId,
      departmentId: seat.departmentId,
      legalEntityId: seat.legalEntityId,
      gradeId: seat.gradeId,
      inclusion: 'added',
      inclusionReason: why,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: performanceReviews.id });
  await s.audit({
    action: 'performance.review.add_person',
    entityType: AUDIT.review,
    entityId: row!.id,
    after: { cycleId, personId, reason: why },
  });
  const login = await userOf(s, personId);
  if (login)
    await notify(s, {
      event: performanceEvents.cycleOpened,
      recipients: [login],
      vars: { cycle: cycle.name },
      link: { path: '/staff/performance/reviews/mine' },
    });
}

/**
 * A review HR may still change: not after its cycle is released or closed, and never their own. The
 * cycle is locked first and then the review, the one order every writer takes them in.
 */
async function reviewToChange(s: ScopedSession, reviewId: string): Promise<PerformanceReviewRow> {
  const where = and(
    eq(performanceReviews.orgId, s.actor.orgId),
    eq(performanceReviews.id, reviewId),
  );
  const [found] = await s.tx
    .select({ cycleId: performanceReviews.cycleId })
    .from(performanceReviews)
    .where(where);
  if (!found) throw new NotFoundError('errors.performance.reviewNotFound');
  const cycle = await loadCycle(s, found.cycleId, true);
  const [review] = await s.tx.select().from(performanceReviews).where(where).for('update');
  if (!review) throw new NotFoundError('errors.performance.reviewNotFound');
  if (cycle.status === 'released' || cycle.status === 'closed' || review.releasedAt)
    throw new ConflictError('errors.performance.reviewReleased');
  const own = await ownPersonOrNull(s);
  if (own && own.personId === review.personId)
    throw new AccessDeniedError('errors.performance.ownReview');
  return review;
}

/** Takes someone out of a cycle (a leaver, a long absence), with a reason; their review is kept, marked excluded. */
export async function excludePerson(
  s: ScopedSession,
  reviewId: string,
  reason: string,
): Promise<void> {
  requireCycleManage(s);
  const why = reasonOf(reason);
  const review = await reviewToChange(s, reviewId);
  if (review.state === 'excluded') return;
  await s.tx
    .update(performanceReviews)
    .set({ state: 'excluded', excludedReason: why, updatedBy: s.actor.userId })
    .where(eq(performanceReviews.id, reviewId));
  await s.audit({
    action: 'performance.review.exclude',
    entityType: AUDIT.review,
    entityId: reviewId,
    before: { state: 'active' },
    after: { state: 'excluded', reason: why },
  });
}

/** Puts an excluded person back (HR changed their mind), with a reason. */
export async function includePerson(
  s: ScopedSession,
  reviewId: string,
  reason: string,
): Promise<void> {
  requireCycleManage(s);
  const why = reasonOf(reason);
  const review = await reviewToChange(s, reviewId);
  if (review.state === 'active') return;
  await s.tx
    .update(performanceReviews)
    .set({ state: 'active', excludedReason: null, updatedBy: s.actor.userId })
    .where(eq(performanceReviews.id, reviewId));
  await s.audit({
    action: 'performance.review.include',
    entityType: AUDIT.review,
    entityId: reviewId,
    before: { state: 'excluded' },
    after: { state: 'active', reason: why },
  });
}

/** Names the manager of a review (when the seat above was vacant on the cut-off date, or HR corrects it), with a reason. */
export async function setReviewManager(
  s: ScopedSession,
  reviewId: string,
  managerPersonId: string,
  reason: string,
): Promise<void> {
  requireCycleManage(s);
  const why = reasonOf(reason);
  const review = await reviewToChange(s, reviewId);
  // Once the manager's review is in, it is that manager's: it is not handed to someone else.
  if (review.managerSubmittedAt) throw new ConflictError('errors.performance.alreadySubmitted');
  if (managerPersonId === review.personId)
    throw new ValidationError('errors.performance.ownManager');
  const [manager] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(
      and(eq(people.orgId, s.actor.orgId), eq(people.id, managerPersonId), eq(people.active, true)),
    );
  if (!manager) throw new NotFoundError('errors.performance.personNotFound');
  await s.tx
    .update(performanceReviews)
    .set({ managerPersonId, updatedBy: s.actor.userId })
    .where(eq(performanceReviews.id, reviewId));
  await s.audit({
    action: 'performance.review.set_manager',
    entityType: AUDIT.review,
    entityId: reviewId,
    before: { managerPersonId: review.managerPersonId },
    after: { managerPersonId, reason: why },
  });
}

export interface SetupOptions {
  departments: { id: string; name: string }[];
  grades: { id: string; code: string; label: string }[];
  legalEntities: { id: string; name: string }[];
}

/** The lists the set-up wizard offers for the population and the templates. */
export async function setupOptions(s: ScopedSession): Promise<SetupOptions> {
  requireCycleManage(s);
  const d = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.orgId, s.actor.orgId))
    .orderBy(asc(departments.name));
  const g = await s.tx
    .select({ id: grades.id, code: grades.code, label: grades.label, rank: grades.rank })
    .from(grades)
    .where(and(eq(grades.orgId, s.actor.orgId), eq(grades.active, true)))
    .orderBy(asc(grades.rank));
  const e = await s.tx
    .select({ id: legalEntities.id, name: legalEntities.legalName })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, s.actor.orgId))
    .orderBy(asc(legalEntities.legalName));
  return {
    departments: d,
    grades: g.map(({ id, code, label }) => ({ id, code, label })),
    legalEntities: e,
  };
}
