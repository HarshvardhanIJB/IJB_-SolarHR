import { z } from 'zod';
import { and, asc, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  applicationPipeline,
  applicationScreening,
  applications,
  applicationStageEvents,
  candidateDuplicates,
  candidates,
  candidateStatusMap,
  candidateTagLinks,
  candidateTags,
  grades,
  jobOpenings,
  type Database,
  openingStages,
  pipelineTemplateGrades,
  pipelineTemplates,
  pipelineTemplateStages,
  rejectionReasons,
  sourceTypes,
} from '@solarhr/db';
import {
  ConflictError,
  DomainError,
  withScope,
  type Actor,
  getFieldCipher,
  hasPermission,
  NotFoundError,
  ScopedSession,
  ValidationError,
} from '@solarhr/core';
import { recruitmentPermissions as p } from '../permissions';
import { sessionToday } from '../util';
import { applicationsPipelineResource, applicationsResource, openingsResource } from '../resources';
import {
  asKind,
  backfillPlacements,
  daysSince,
  ensureDefaultTemplate,
  ensureOpeningStages,
  placeApplication,
  stageOfKind,
} from './internal';
import { runStageChangeHooks, type StageRef } from './hooks';
import {
  candidateStatusKeys,
  checkMove,
  defaultCandidateStatus,
  isStageKind,
  stageKinds,
  stageSetIssues,
  type StageKind,
} from './state';

const MAX_CARDS = 600;

// ── board ────────────────────────────────────────────────────────────────────────────────────────

export interface StageView {
  id: string;
  key: string;
  name: string;
  kind: StageKind;
  position: number;
  tint: number | null;
  count: number;
}

export interface CardView {
  applicationId: string;
  candidateId: string;
  number: string;
  fullName: string;
  totalExperienceYears: number | null;
  currentLocation: string | null;
  solarExperience: boolean | null;
  noticePeriodDays: number | null;
  sourceName: string;
  stageId: string;
  version: number;
  enteredAt: string;
  daysInStage: number;
  submittedAt: string;
  hasResume: boolean;
  tags: { id: string; name: string; tint: number | null }[];
  rejectionReason: string | null;
  possibleDuplicate: boolean;
  /** Screening knock-out flag (WP-15): the application does not meet these requirements. Only a flag. */
  knockout: string[];
}

export interface BoardView {
  opening: { id: string; title: string; status: string; departmentId: string };
  stages: StageView[];
  cards: CardView[];
  truncated: boolean;
  can: { move: boolean; message: boolean; tag: boolean; enter: boolean; export: boolean };
}

/** The board of one opening: its own stage copy and the applications in the viewer's scope. */
export async function getBoard(
  s: ScopedSession,
  openingId: string,
  filter: { search?: string | undefined; knockout?: boolean | undefined } = {},
): Promise<BoardView> {
  const orgId = s.actor.orgId;
  const opening = await s.get(openingsResource, openingId);
  const stages = await ensureOpeningStages(s.tx, orgId, openingId);
  await backfillPlacements(s.tx, orgId, { openingId });

  const scope = await s.where(applicationsResource, p['recruitment.application.read']);
  const search = filter.search?.trim();
  const rows = await s.tx
    .select({
      a: applications,
      pipe: applicationPipeline,
      source: sourceTypes.name,
      reason: rejectionReasons.name,
    })
    .from(applications)
    .innerJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
    .innerJoin(sourceTypes, eq(sourceTypes.id, applications.sourceTypeId))
    .leftJoin(rejectionReasons, eq(rejectionReasons.id, applicationPipeline.rejectionReasonId))
    .where(
      and(
        scope,
        eq(applications.openingId, openingId),
        search
          ? sql`${applications.fullName} ilike ${`%${search.replace(/[%_\\]/g, '\\$&')}%`}`
          : undefined,
        filter.knockout
          ? sql`exists (select 1 from ${applicationScreening} where ${applicationScreening.applicationId} = ${applications.id} and ${applicationScreening.knockedOut})`
          : undefined,
      ),
    )
    .orderBy(asc(applicationPipeline.stageEnteredAt), asc(applications.number))
    .limit(MAX_CARDS + 1);
  const truncated = rows.length > MAX_CARDS;
  const visible = truncated ? rows.slice(0, MAX_CARDS) : rows;

  const candidateIds = [...new Set(visible.map((r) => r.pipe.candidateId))];
  const tagRows = candidateIds.length
    ? await s.tx
        .select({
          candidateId: candidateTagLinks.candidateId,
          id: candidateTags.id,
          name: candidateTags.name,
          tint: candidateTags.tint,
        })
        .from(candidateTagLinks)
        .innerJoin(candidateTags, eq(candidateTags.id, candidateTagLinks.tagId))
        .where(
          and(
            eq(candidateTagLinks.orgId, orgId),
            inArray(candidateTagLinks.candidateId, candidateIds),
            eq(candidateTags.active, true),
          ),
        )
    : [];
  const dupRows = candidateIds.length
    ? await s.tx
        .select({ a: candidateDuplicates.candidateAId, b: candidateDuplicates.candidateBId })
        .from(candidateDuplicates)
        .where(
          and(
            eq(candidateDuplicates.orgId, orgId),
            eq(candidateDuplicates.status, 'open'),
            sql`(${candidateDuplicates.candidateAId} in ${candidateIds} or ${candidateDuplicates.candidateBId} in ${candidateIds})`,
          ),
        )
    : [];
  const tagsOf = new Map<string, CardView['tags']>();
  for (const t of tagRows) {
    const list = tagsOf.get(t.candidateId) ?? [];
    list.push({ id: t.id, name: t.name, tint: t.tint });
    tagsOf.set(t.candidateId, list);
  }
  const duplicated = new Set(dupRows.flatMap((d) => [d.a, d.b]));
  const flags = visible.length
    ? await s.tx
        .select({ id: applicationScreening.applicationId, failures: applicationScreening.failures })
        .from(applicationScreening)
        .where(
          and(
            eq(applicationScreening.orgId, orgId),
            eq(applicationScreening.knockedOut, true),
            inArray(
              applicationScreening.applicationId,
              visible.map((r) => r.a.id),
            ),
          ),
        )
    : [];
  const knockoutOf = new Map(flags.map((f) => [f.id, f.failures.map((x) => x.question)]));
  const now = new Date();

  const cards: CardView[] = visible.map(({ a, pipe, source, reason }) => ({
    applicationId: a.id,
    candidateId: pipe.candidateId,
    number: a.number,
    fullName: a.fullName,
    totalExperienceYears: a.totalExperienceYears === null ? null : Number(a.totalExperienceYears),
    currentLocation: a.currentLocation,
    solarExperience: a.solarExperience,
    noticePeriodDays: a.noticePeriodDays,
    sourceName: source,
    stageId: pipe.stageId,
    version: pipe.version,
    enteredAt: pipe.stageEnteredAt.toISOString(),
    daysInStage: daysSince(pipe.stageEnteredAt, now),
    submittedAt: a.submittedAt.toISOString(),
    hasResume: a.resumeDocumentId !== null,
    tags: tagsOf.get(pipe.candidateId) ?? [],
    rejectionReason: reason ?? null,
    possibleDuplicate: duplicated.has(pipe.candidateId),
    knockout: knockoutOf.get(a.id) ?? [],
  }));
  const counts = new Map<string, number>();
  for (const c of cards) counts.set(c.stageId, (counts.get(c.stageId) ?? 0) + 1);

  return {
    opening: {
      id: opening.id,
      title: opening.publicTitle,
      status: opening.status,
      departmentId: opening.departmentId,
    },
    stages: stages.map((stage) => ({
      id: stage.id,
      key: stage.key,
      name: stage.name,
      kind: asKind(stage.kind),
      position: stage.position,
      tint: stage.tint,
      count: counts.get(stage.id) ?? 0,
    })),
    cards,
    truncated,
    can: {
      move: hasPermission(s.actor, p['recruitment.pipeline.manage']),
      message: hasPermission(s.actor, p['recruitment.message.send']),
      tag: hasPermission(s.actor, p['recruitment.candidate.manage']),
      enter: hasPermission(s.actor, p['recruitment.application.create']),
      export: hasPermission(s.actor, p['recruitment.application.export']),
    },
  };
}

// ── moves ────────────────────────────────────────────────────────────────────────────────────────

export const moveInputSchema = z
  .object({
    applicationId: z.uuid(),
    toStageId: z.uuid().optional(),
    toKind: z.enum(stageKinds).optional(),
    /** The version of the card the person saw. Omitted for bulk moves, which act on what is there now. */
    expectedVersion: z.number().int().min(0).optional(),
    reasonId: z.uuid().optional(),
    note: z.string().trim().max(500).optional(),
  })
  .refine((v) => Boolean(v.toStageId) !== Boolean(v.toKind), { message: 'target' });
export type MoveInput = z.input<typeof moveInputSchema>;

export interface MoveResult {
  applicationId: string;
  stageId: string;
  kind: StageKind;
  version: number;
  enteredAt: string;
}

export interface MoveContext {
  via?: 'board' | 'bulk' | 'service';
  /** Only the joining package may place an application in a `hired` stage. */
  allowHired?: boolean;
}

/**
 * Moves one application. The pipeline row is locked, the version the person saw is compared with
 * the current one (two people dragging at once cannot overwrite each other), the transition is
 * checked by the pure state rules, and the move is audited and appended to the event table.
 */
export async function moveApplication(
  s: ScopedSession,
  raw: MoveInput,
  context: MoveContext = {},
): Promise<MoveResult> {
  const input = moveInputSchema.parse(raw);
  const orgId = s.actor.orgId;
  const scope = await s.where(applicationsPipelineResource, p['recruitment.pipeline.manage']);
  const [application] = await s.tx
    .select()
    .from(applications)
    .where(and(scope, eq(applications.id, input.applicationId)))
    .limit(1)
    .for('update');
  if (!application) throw new NotFoundError();

  const lockPipe = async () =>
    (
      await s.tx
        .select()
        .from(applicationPipeline)
        .where(eq(applicationPipeline.applicationId, application.id))
        .for('update')
    )[0];
  let pipe = await lockPipe();
  if (!pipe) {
    await placeApplication(s.tx, orgId, application);
    pipe = await lockPipe();
  }
  if (!pipe) throw new NotFoundError();
  if (input.expectedVersion !== undefined && pipe.version !== input.expectedVersion) {
    throw new ConflictError('errors.pipeline.conflict');
  }

  const stages = await ensureOpeningStages(s.tx, orgId, application.openingId);
  const from = stages.find((stage) => stage.id === pipe.stageId);
  const to = input.toStageId
    ? stages.find((stage) => stage.id === input.toStageId)
    : stageOfKind(stages, input.toKind!);
  if (!from || !to) throw new ValidationError('errors.pipeline.unknownStage');

  const check = checkMove({
    from: asKind(from.kind),
    to: asKind(to.kind),
    sameStage: from.id === to.id,
    hasReason: Boolean(input.reasonId),
    ...(context.allowHired ? { allowHired: true } : {}),
  });
  if (!check.ok) throw new ValidationError(`errors.pipeline.${check.code}`);

  let reasonId: string | null = null;
  let reasonName: string | null = null;
  if (to.kind === 'rejected') {
    const [reason] = await s.tx
      .select()
      .from(rejectionReasons)
      .where(
        and(
          eq(rejectionReasons.orgId, orgId),
          eq(rejectionReasons.id, input.reasonId!),
          eq(rejectionReasons.active, true),
        ),
      );
    if (!reason) throw new ValidationError('errors.pipeline.reasonRequired');
    reasonId = reason.id;
    reasonName = reason.name;
  }
  const note = input.note?.trim() || null;
  // One time for the move: the board position and its history agree (see `insertApplication`).
  const at = new Date();

  const [updated] = await s.tx
    .update(applicationPipeline)
    .set({
      stageId: to.id,
      version: pipe.version + 1,
      stageEnteredAt: at,
      rejectionReasonId: reasonId,
      rejectionNote: to.kind === 'rejected' ? note : null,
      updatedAt: at,
    })
    .where(
      and(
        eq(applicationPipeline.applicationId, application.id),
        eq(applicationPipeline.version, pipe.version),
      ),
    )
    .returning();
  if (!updated) throw new ConflictError('errors.pipeline.conflict');
  await s.tx
    .update(applications)
    .set({ status: to.kind, updatedAt: at, updatedBy: s.actor.userId })
    .where(eq(applications.id, application.id));
  const via = context.via ?? 'board';
  await s.tx.insert(applicationStageEvents).values({
    orgId,
    applicationId: application.id,
    openingId: application.openingId,
    fromStageId: from.id,
    toStageId: to.id,
    fromKind: from.kind,
    toKind: to.kind,
    fromName: from.name,
    toName: to.name,
    reasonId,
    note,
    via,
    actorUserId: s.actor.userId,
    createdAt: at,
  });
  // The audit entry names stages and the reason, never the applicant's details.
  await s.audit({
    action: 'recruitment.application.stage_change',
    entityType: 'recruitment.application',
    entityId: application.id,
    before: { stage: from.name, kind: from.kind, version: pipe.version },
    after: {
      stage: to.name,
      kind: to.kind,
      version: updated.version,
      ...(reasonName ? { reason: reasonName } : {}),
      via,
    },
  });
  await s.tx
    .update(candidates)
    .set({ lastActivityAt: sql`now()` })
    .where(eq(candidates.id, pipe.candidateId));

  const ref = (stage: typeof from): StageRef => ({
    id: stage.id,
    kind: asKind(stage.kind),
    name: stage.name,
  });
  await runStageChangeHooks(s, {
    application: { ...application, status: to.kind },
    candidateId: pipe.candidateId,
    from: ref(from),
    to: ref(to),
    via,
  });
  return {
    applicationId: application.id,
    stageId: to.id,
    kind: asKind(to.kind),
    version: updated.version,
    enteredAt: updated.stageEnteredAt.toISOString(),
  };
}

/**
 * For the joining package: places an application in the `hired` stage of its opening. The board
 * never does this; the package that makes the employment calls it in its own transaction.
 */
export async function markApplicationHired(
  s: ScopedSession,
  applicationId: string,
  options: { note?: string } = {},
): Promise<MoveResult> {
  return moveApplication(
    s,
    { applicationId, toKind: 'hired', ...(options.note ? { note: options.note } : {}) },
    { via: 'service', allowHired: true },
  );
}

export interface BulkItemResult {
  /** The application id (candidate id for invitations). */
  id: string;
  ok: boolean;
  /** Translation key of the refusal. */
  error?: string;
}

/** Runs `work` per item in its own savepoint: one refusal never undoes the others. */
export async function forEachApplication(
  s: ScopedSession,
  ids: readonly string[],
  work: (inner: ScopedSession, id: string) => Promise<unknown>,
): Promise<BulkItemResult[]> {
  const results: BulkItemResult[] = [];
  for (const id of [...new Set(ids)]) {
    try {
      await s.tx.transaction((tx) => work(new ScopedSession(tx, s.actor, getFieldCipher()), id));
      results.push({ id, ok: true });
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      results.push({ id, ok: false, error: error.code });
    }
  }
  return results;
}

export const bulkMoveSchema = z
  .object({
    applicationIds: z.array(z.uuid()).min(1).max(200),
    toStageId: z.uuid().optional(),
    toKind: z.enum(stageKinds).optional(),
    reasonId: z.uuid().optional(),
    note: z.string().trim().max(500).optional(),
  })
  .refine((v) => Boolean(v.toStageId) !== Boolean(v.toKind), { message: 'target' });
export type BulkMoveInput = z.input<typeof bulkMoveSchema>;

/** Moves many applications to one stage (or to the first stage of one kind in each opening). */
export async function bulkMove(s: ScopedSession, raw: BulkMoveInput): Promise<BulkItemResult[]> {
  const input = bulkMoveSchema.parse(raw);
  // Refused as a whole, not item by item, for someone who may not move applications at all.
  await s.where(applicationsPipelineResource, p['recruitment.pipeline.manage']);
  return forEachApplication(s, input.applicationIds, (inner, applicationId) =>
    moveApplication(
      inner,
      {
        applicationId,
        ...(input.toStageId ? { toStageId: input.toStageId } : { toKind: input.toKind! }),
        ...(input.reasonId ? { reasonId: input.reasonId } : {}),
        ...(input.note ? { note: input.note } : {}),
      },
      { via: 'bulk' },
    ),
  );
}

export async function listStageEvents(s: ScopedSession, applicationIds: string[]) {
  if (applicationIds.length === 0) return [];
  const scope = await s.where(applicationsResource, p['recruitment.application.read']);
  return s.tx
    .select({
      e: applicationStageEvents,
      number: applications.number,
      reason: rejectionReasons.name,
    })
    .from(applicationStageEvents)
    .innerJoin(applications, eq(applications.id, applicationStageEvents.applicationId))
    .leftJoin(rejectionReasons, eq(rejectionReasons.id, applicationStageEvents.reasonId))
    .where(and(scope, inArray(applicationStageEvents.applicationId, applicationIds)))
    .orderBy(desc(applicationStageEvents.createdAt), desc(applicationStageEvents.seq));
}

/** The stage an application is in now (for the interview and offer packages). */
export async function getApplicationStage(s: ScopedSession, applicationId: string) {
  const scope = await s.where(applicationsResource, p['recruitment.application.read']);
  const [row] = await s.tx
    .select({ stage: openingStages, version: applicationPipeline.version })
    .from(applications)
    .innerJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
    .innerJoin(openingStages, eq(openingStages.id, applicationPipeline.stageId))
    .where(and(scope, eq(applications.id, applicationId)));
  if (!row) throw new NotFoundError();
  return {
    stageId: row.stage.id,
    key: row.stage.key,
    name: row.stage.name,
    kind: asKind(row.stage.kind),
    version: row.version,
  };
}

// ── settings: stage sets, rejection reasons, candidate status labels ─────────────────────────────

const stageSchema = z.object({
  key: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(40),
  kind: z.string(),
  tint: z.number().int().min(1).max(8).nullish(),
});

export const templateSchema = z.object({
  name: z.string().trim().min(2).max(80),
  isDefault: z.boolean().default(false),
  gradeIds: z.array(z.uuid()).max(40).default([]),
  stages: z.array(stageSchema).min(1).max(20),
});
export type TemplateInput = z.input<typeof templateSchema>;

function requireSettings(s: ScopedSession) {
  if (!hasPermission(s.actor, p['recruitment.pipeline.settings'])) {
    throw new NotFoundError();
  }
}

export interface TemplateView {
  id: string;
  name: string;
  isDefault: boolean;
  active: boolean;
  gradeIds: string[];
  stages: { key: string; name: string; kind: StageKind; tint: number | null }[];
  openingsUsing: number;
}

export async function listPipelineTemplates(s: ScopedSession): Promise<{
  templates: TemplateView[];
  grades: { id: string; name: string }[];
}> {
  const orgId = s.actor.orgId;
  if (!hasPermission(s.actor, p['recruitment.pipeline.settings'])) {
    if (!hasPermission(s.actor, p['recruitment.application.read'])) throw new NotFoundError();
  }
  await ensureDefaultTemplate(s.tx, orgId);
  const templates = await s.tx
    .select()
    .from(pipelineTemplates)
    .where(eq(pipelineTemplates.orgId, orgId))
    .orderBy(desc(pipelineTemplates.isDefault), asc(pipelineTemplates.name));
  const stages = await s.tx
    .select()
    .from(pipelineTemplateStages)
    .where(eq(pipelineTemplateStages.orgId, orgId))
    .orderBy(asc(pipelineTemplateStages.position));
  const links = await s.tx
    .select()
    .from(pipelineTemplateGrades)
    .where(eq(pipelineTemplateGrades.orgId, orgId));
  const gradeRows = await s.tx
    .select({ id: grades.id, name: sql<string>`${grades.code} || ' · ' || ${grades.label}` })
    .from(grades)
    .where(eq(grades.orgId, orgId))
    .orderBy(grades.rank);
  const used = await s.tx
    .select({
      id: openingStages.sourceTemplateId,
      n: sql<number>`count(distinct ${openingStages.openingId})::int`,
    })
    .from(openingStages)
    .where(eq(openingStages.orgId, orgId))
    .groupBy(openingStages.sourceTemplateId);
  const usedBy = new Map(used.map((u) => [u.id, u.n]));
  return {
    grades: gradeRows,
    templates: templates.map((t) => ({
      id: t.id,
      name: t.name,
      isDefault: t.isDefault,
      active: t.active,
      gradeIds: links.filter((l) => l.templateId === t.id).map((l) => l.gradeId),
      stages: stages
        .filter((st) => st.templateId === t.id)
        .map((st) => ({ key: st.key, name: st.name, kind: asKind(st.kind), tint: st.tint })),
      openingsUsing: usedBy.get(t.id) ?? 0,
    })),
  };
}

/**
 * Creates or replaces a stage set. Openings that already copied an earlier version keep their
 * own stages: editing a template never moves a live candidate.
 */
export async function savePipelineTemplate(
  s: ScopedSession,
  templateId: string | null,
  raw: TemplateInput,
): Promise<{ id: string }> {
  requireSettings(s);
  const orgId = s.actor.orgId;
  const input = templateSchema.parse(raw);
  const issues = stageSetIssues(input.stages);
  if (issues.length > 0) throw new ValidationError(`errors.pipeline.stageSet.${issues[0]}`);
  const kinds = input.stages.map((st) => st.kind).filter(isStageKind);
  if (kinds.length !== input.stages.length)
    throw new ValidationError('errors.pipeline.stageSet.kind');

  let id = templateId;
  const before = id
    ? (await listPipelineTemplates(s)).templates.find((t) => t.id === id)
    : undefined;
  if (id && !before) throw new NotFoundError();
  if (input.isDefault && input.gradeIds.length > 0) {
    throw new ValidationError('errors.pipeline.defaultHasGrades');
  }
  if (input.isDefault) {
    await s.tx
      .update(pipelineTemplates)
      .set({ isDefault: false })
      .where(and(eq(pipelineTemplates.orgId, orgId), eq(pipelineTemplates.isDefault, true)));
  }
  try {
    if (id) {
      await s.tx
        .update(pipelineTemplates)
        .set({ name: input.name, isDefault: input.isDefault, updatedBy: s.actor.userId })
        .where(and(eq(pipelineTemplates.orgId, orgId), eq(pipelineTemplates.id, id)));
      await s.tx.delete(pipelineTemplateStages).where(eq(pipelineTemplateStages.templateId, id));
      await s.tx.delete(pipelineTemplateGrades).where(eq(pipelineTemplateGrades.templateId, id));
    } else {
      const [row] = await s.tx
        .insert(pipelineTemplates)
        .values({
          orgId,
          name: input.name,
          isDefault: input.isDefault,
          createdBy: s.actor.userId,
          updatedBy: s.actor.userId,
        })
        .returning({ id: pipelineTemplates.id });
      id = row!.id;
    }
    await s.tx.insert(pipelineTemplateStages).values(
      input.stages.map((st, index) => ({
        orgId,
        templateId: id!,
        key: st.key,
        name: st.name,
        kind: st.kind,
        position: index,
        tint: st.tint ?? null,
      })),
    );
    if (input.gradeIds.length > 0) {
      await s.tx
        .delete(pipelineTemplateGrades)
        .where(
          and(
            eq(pipelineTemplateGrades.orgId, orgId),
            inArray(pipelineTemplateGrades.gradeId, input.gradeIds),
          ),
        );
      await s.tx
        .insert(pipelineTemplateGrades)
        .values(input.gradeIds.map((gradeId) => ({ orgId, templateId: id!, gradeId })));
    }
  } catch (error) {
    if (
      error instanceof Error &&
      /pipeline_templates_org_name_uq|duplicate key/.test(String(error.cause ?? error.message))
    ) {
      throw new ConflictError('errors.pipeline.templateName');
    }
    throw error;
  }
  await s.audit({
    action: before
      ? 'recruitment.pipeline_template.update'
      : 'recruitment.pipeline_template.create',
    entityType: 'recruitment.pipeline_template',
    entityId: id!,
    before: before
      ? { name: before.name, stages: before.stages.map((st) => `${st.key}:${st.kind}`) }
      : null,
    after: {
      name: input.name,
      stages: input.stages.map((st) => `${st.key}:${st.kind}`),
      gradeIds: input.gradeIds,
    },
  });
  return { id: id! };
}

export async function setPipelineTemplateActive(s: ScopedSession, id: string, active: boolean) {
  requireSettings(s);
  const [row] = await s.tx
    .select()
    .from(pipelineTemplates)
    .where(and(eq(pipelineTemplates.orgId, s.actor.orgId), eq(pipelineTemplates.id, id)));
  if (!row) throw new NotFoundError();
  if (row.isDefault && !active) throw new ValidationError('errors.pipeline.defaultStays');
  await s.tx.update(pipelineTemplates).set({ active }).where(eq(pipelineTemplates.id, id));
  await s.audit({
    action: active
      ? 'recruitment.pipeline_template.activate'
      : 'recruitment.pipeline_template.deactivate',
    entityType: 'recruitment.pipeline_template',
    entityId: id,
    before: { active: row.active },
    after: { active },
  });
}

export async function listRejectionReasons(
  s: ScopedSession,
  opts: { all?: boolean | undefined } = {},
) {
  if (!hasPermission(s.actor, p['recruitment.application.read'])) throw new NotFoundError();
  const orgId = s.actor.orgId;
  const rows = await s.tx
    .select()
    .from(rejectionReasons)
    .where(
      and(
        eq(rejectionReasons.orgId, orgId),
        opts.all ? undefined : eq(rejectionReasons.active, true),
      ),
    )
    .orderBy(asc(rejectionReasons.position), asc(rejectionReasons.name));
  return rows.map((r) => ({ id: r.id, key: r.key, name: r.name, active: r.active }));
}

export const reasonSchema = z.object({ name: z.string().trim().min(2).max(80) });

export async function saveRejectionReason(
  s: ScopedSession,
  id: string | null,
  raw: z.input<typeof reasonSchema>,
) {
  requireSettings(s);
  const orgId = s.actor.orgId;
  const { name } = reasonSchema.parse(raw);
  if (id) {
    const [row] = await s.tx
      .update(rejectionReasons)
      .set({ name })
      .where(and(eq(rejectionReasons.orgId, orgId), eq(rejectionReasons.id, id)))
      .returning();
    if (!row) throw new NotFoundError();
    await s.audit({
      action: 'recruitment.rejection_reason.update',
      entityType: 'recruitment.rejection_reason',
      entityId: id,
      after: { name },
    });
    return { id };
  }
  const key =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 40) || 'reason';
  const [last] = await s.tx
    .select({ max: sql<number>`coalesce(max(${rejectionReasons.position}), 0)::int` })
    .from(rejectionReasons)
    .where(eq(rejectionReasons.orgId, orgId));
  const [row] = await s.tx
    .insert(rejectionReasons)
    .values({
      orgId,
      key: `${key}_${Date.now().toString(36)}`,
      name,
      position: (last?.max ?? 0) + 1,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'recruitment.rejection_reason.create',
    entityType: 'recruitment.rejection_reason',
    entityId: row!.id,
    after: { name },
  });
  return { id: row!.id };
}

export async function setRejectionReasonActive(s: ScopedSession, id: string, active: boolean) {
  requireSettings(s);
  const [row] = await s.tx
    .update(rejectionReasons)
    .set({ active })
    .where(and(eq(rejectionReasons.orgId, s.actor.orgId), eq(rejectionReasons.id, id)))
    .returning();
  if (!row) throw new NotFoundError();
  await s.audit({
    action: 'recruitment.rejection_reason.set_active',
    entityType: 'recruitment.rejection_reason',
    entityId: id,
    after: { active },
  });
}

/** What a candidate sees for each stage kind: the org's mapping, else the default. */
export async function candidateStatusLabels(
  ex: ScopedSession['tx'],
  orgId: string,
): Promise<Record<StageKind, string>> {
  const rows = await ex
    .select()
    .from(candidateStatusMap)
    .where(eq(candidateStatusMap.orgId, orgId));
  const map = { ...defaultCandidateStatus };
  for (const row of rows) if (isStageKind(row.kind)) map[row.kind] = row.labelKey;
  return map;
}

export async function getCandidateStatusMap(s: ScopedSession) {
  requireSettings(s);
  return candidateStatusLabels(s.tx, s.actor.orgId);
}

export const statusMapSchema = z.partialRecord(z.enum(stageKinds), z.enum(candidateStatusKeys));

export async function setCandidateStatusMap(
  s: ScopedSession,
  raw: z.input<typeof statusMapSchema>,
) {
  requireSettings(s);
  const orgId = s.actor.orgId;
  const input = statusMapSchema.parse(raw);
  const before = await candidateStatusLabels(s.tx, orgId);
  for (const [kind, labelKey] of Object.entries(input)) {
    await s.tx
      .insert(candidateStatusMap)
      .values({ orgId, kind, labelKey })
      .onConflictDoUpdate({
        target: [candidateStatusMap.orgId, candidateStatusMap.kind],
        set: { labelKey },
      });
  }
  await s.audit({
    action: 'recruitment.candidate_status_map.update',
    entityType: 'recruitment.candidate_status_map',
    entityId: orgId,
    before,
    after: await candidateStatusLabels(s.tx, orgId),
  });
}

export interface MyApplicationStatus {
  id: string;
  number: string;
  openingTitle: string;
  department: string;
  /** Translation key under `pipeline.candidateStatus`, mapped from the stage kind (data). */
  statusKey: string;
  submittedAt: string;
  slug: string | null;
  open: boolean;
}

/**
 * What a candidate sees: their own applications with a friendly status mapped from the stage kind.
 * Never the stage name, notes, messages or the rejection reason.
 */
export async function listMyApplicationStatuses(
  db: Database,
  actor: Actor,
): Promise<MyApplicationStatus[]> {
  if (actor.userType !== 'candidate' || !actor.userId) return [];
  return withScope(db, actor, async (s) => {
    const orgId = actor.orgId;
    const today = await sessionToday(s);
    const labels = await candidateStatusLabels(s.tx, orgId);
    const rows = await s.tx
      .select({
        a: applications,
        o: jobOpenings,
        kind: openingStages.kind,
      })
      .from(applications)
      .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
      .leftJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
      .leftJoin(openingStages, eq(openingStages.id, applicationPipeline.stageId))
      .where(and(eq(applications.orgId, orgId), eq(applications.candidateUserId, actor.userId!)))
      .orderBy(desc(applications.submittedAt));
    const depts = new Map(
      (
        await s.tx.execute<{ id: string; name: string }>(
          sql`select id, name from departments where org_id = ${orgId}`,
        )
      ).rows.map((d) => [d.id, d.name]),
    );
    return rows.map(({ a, o, kind }) => ({
      id: a.id,
      number: a.number,
      openingTitle: o.publicTitle,
      department: depts.get(o.departmentId) ?? '',
      statusKey: labels[asKind(kind ?? a.status)],
      submittedAt: a.submittedAt.toISOString(),
      slug: o.slug,
      open: o.status === 'published' && (o.closesOn === null || o.closesOn >= today),
    }));
  });
}

export { ensureOpeningStages };
