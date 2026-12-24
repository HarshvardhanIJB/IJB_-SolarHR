import { and, asc, eq, inArray, isNull } from '@solarhr/db/orm';
import {
  applicationPipeline,
  applications,
  applicationStageEvents,
  jobOpenings,
  openingStages,
  pipelineTemplateGrades,
  pipelineTemplates,
  pipelineTemplateStages,
  requisitions,
  type Executor,
} from '@solarhr/db';
import type { ApplicationRow } from '../applications/hooks';
import { resolveCandidate } from '../candidates/resolve';
import { defaultStageSet, isStageKind, type StageKind } from './state';

export type StageRow = typeof openingStages.$inferSelect;

export const asKind = (value: string): StageKind => (isStageKind(value) ? value : 'new');

/** The default stage set, created the first time an organisation needs one. */
export async function ensureDefaultTemplate(ex: Executor, orgId: string): Promise<string> {
  const find = async () => {
    const [row] = await ex
      .select({ id: pipelineTemplates.id })
      .from(pipelineTemplates)
      .where(
        and(
          eq(pipelineTemplates.orgId, orgId),
          eq(pipelineTemplates.isDefault, true),
          eq(pipelineTemplates.active, true),
        ),
      );
    return row?.id;
  };
  const existing = await find();
  if (existing) return existing;
  await ex
    .insert(pipelineTemplates)
    .values({ orgId, name: 'Standard hiring pipeline', isDefault: true })
    .onConflictDoNothing();
  const id = (await find())!;
  await ex
    .insert(pipelineTemplateStages)
    .values(
      defaultStageSet.map((stage, index) => ({
        orgId,
        templateId: id,
        key: stage.key,
        name: stage.name,
        kind: stage.kind,
        position: index,
        tint: stage.tint,
      })),
    )
    .onConflictDoNothing();
  return id;
}

/**
 * The opening's own copy of the stages. The first call copies the template that fits the seat's
 * grade (else the default); later template edits never touch the copy.
 */
export async function ensureOpeningStages(
  ex: Executor,
  orgId: string,
  openingId: string,
): Promise<StageRow[]> {
  const load = () =>
    ex
      .select()
      .from(openingStages)
      .where(and(eq(openingStages.orgId, orgId), eq(openingStages.openingId, openingId)))
      .orderBy(asc(openingStages.position));
  const existing = await load();
  if (existing.length > 0) return existing;

  const [grade] = await ex
    .select({ gradeId: requisitions.gradeId })
    .from(jobOpenings)
    .innerJoin(requisitions, eq(requisitions.id, jobOpenings.requisitionId))
    .where(and(eq(jobOpenings.orgId, orgId), eq(jobOpenings.id, openingId)));
  let templateId: string | undefined;
  if (grade) {
    const [override] = await ex
      .select({ id: pipelineTemplates.id })
      .from(pipelineTemplateGrades)
      .innerJoin(pipelineTemplates, eq(pipelineTemplates.id, pipelineTemplateGrades.templateId))
      .where(
        and(
          eq(pipelineTemplateGrades.orgId, orgId),
          eq(pipelineTemplateGrades.gradeId, grade.gradeId),
          eq(pipelineTemplates.active, true),
        ),
      );
    templateId = override?.id;
  }
  templateId ??= await ensureDefaultTemplate(ex, orgId);
  const template = await ex
    .select()
    .from(pipelineTemplateStages)
    .where(eq(pipelineTemplateStages.templateId, templateId))
    .orderBy(asc(pipelineTemplateStages.position));
  await ex
    .insert(openingStages)
    .values(
      template.map((stage, index) => ({
        orgId,
        openingId,
        sourceTemplateId: templateId,
        key: stage.key,
        name: stage.name,
        kind: stage.kind,
        position: index,
        tint: stage.tint,
      })),
    )
    .onConflictDoNothing();
  return load();
}

/** The first stage of kind `kind` (lowest position), or undefined. */
export const stageOfKind = (stages: StageRow[], kind: StageKind) =>
  stages.find((stage) => stage.kind === kind);

/** Puts a new application in the first stage of its opening and links it to its candidate. */
export async function placeApplication(
  ex: Executor,
  orgId: string,
  application: ApplicationRow,
): Promise<void> {
  const stages = await ensureOpeningStages(ex, orgId, application.openingId);
  const first = stageOfKind(stages, 'new') ?? stages[0]!;
  const candidateId = await resolveCandidate(ex, orgId, application);
  const inserted = await ex
    .insert(applicationPipeline)
    .values({
      orgId,
      applicationId: application.id,
      openingId: application.openingId,
      candidateId,
      stageId: first.id,
      // The application entered its first stage when it was submitted.
      stageEnteredAt: application.submittedAt,
    })
    .onConflictDoNothing()
    .returning({ id: applicationPipeline.applicationId });
  if (inserted.length === 0) return;
  await ex.insert(applicationStageEvents).values({
    orgId,
    applicationId: application.id,
    openingId: application.openingId,
    fromStageId: null,
    toStageId: first.id,
    fromKind: null,
    toKind: first.kind,
    fromName: null,
    toName: first.name,
    via: 'system',
    actorUserId: application.enteredByUserId,
    createdAt: application.submittedAt,
  });
}

/** Applications that arrived before this package (no board position yet) are placed now. */
export async function backfillPlacements(
  ex: Executor,
  orgId: string,
  filter: { openingId?: string; applicationIds?: string[] } = {},
): Promise<number> {
  const rows = await ex
    .select({ a: applications })
    .from(applications)
    .leftJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
    .where(
      and(
        eq(applications.orgId, orgId),
        isNull(applicationPipeline.applicationId),
        filter.openingId ? eq(applications.openingId, filter.openingId) : undefined,
        filter.applicationIds ? inArray(applications.id, filter.applicationIds) : undefined,
      ),
    )
    .orderBy(asc(applications.submittedAt))
    .limit(1000);
  for (const { a } of rows) await placeApplication(ex, orgId, a);
  return rows.length;
}

/** Days between two instants, rounded down (for "days in stage"). */
export const daysSince = (from: Date, now = new Date()) =>
  Math.max(0, Math.floor((now.getTime() - from.getTime()) / 86_400_000));
