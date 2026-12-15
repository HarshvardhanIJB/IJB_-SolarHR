import { z } from 'zod';
import { and, asc, eq, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  designations,
  grades,
  interviewRounds,
  interviews,
  positionVersions,
  scorecardCompetencies,
  scorecardTemplates,
  scorecardTemplateTargets,
  type Executor,
  type ScorecardSnapshot,
} from '@solarhr/db';
import { hasPermission, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { recruitmentPermissions as p } from '../permissions';

/*
 * Scorecard templates (REC-09): competencies with descriptions and a rating scale, chosen by the
 * seat's designation or grade. All data: HR edits them in the settings. An interview copies the
 * template it uses (the snapshot), so later edits never change feedback already given.
 */

type TemplateRow = typeof scorecardTemplates.$inferSelect;
type CompetencyRow = typeof scorecardCompetencies.$inferSelect;

export const toSnapshot = (t: TemplateRow, competencies: CompetencyRow[]): ScorecardSnapshot => ({
  scaleMin: t.scaleMin,
  scaleMax: t.scaleMax,
  scaleLabels: t.scaleLabels,
  competencies: [...competencies]
    .sort((a, b) => a.position - b.position)
    .map((c) => ({ key: c.key, name: c.name, description: c.description })),
});

/**
 * The template for an interview: the round's own template, else the one chosen for the seat's
 * designation, else for its grade, else the organisation default.
 */
export async function resolveScorecardTemplate(
  ex: Executor,
  orgId: string,
  input: { roundTemplateId: string | null; positionId: string; today: string },
): Promise<(ScorecardSnapshot & { templateId: string }) | null> {
  const load = async (templateId: string) => {
    const [template] = await ex
      .select()
      .from(scorecardTemplates)
      .where(
        and(
          eq(scorecardTemplates.orgId, orgId),
          eq(scorecardTemplates.id, templateId),
          eq(scorecardTemplates.active, true),
        ),
      );
    if (!template) return null;
    const competencies = await ex
      .select()
      .from(scorecardCompetencies)
      .where(eq(scorecardCompetencies.templateId, template.id));
    if (competencies.length === 0) return null;
    return { ...toSnapshot(template, competencies), templateId: template.id };
  };
  if (input.roundTemplateId) {
    const found = await load(input.roundTemplateId);
    if (found) return found;
  }
  const [version] = await ex
    .select({ gradeId: positionVersions.gradeId, designationId: positionVersions.designationId })
    .from(positionVersions)
    .where(
      and(
        eq(positionVersions.orgId, orgId),
        eq(positionVersions.positionId, input.positionId),
        lte(positionVersions.effectiveFrom, input.today),
        or(
          isNull(positionVersions.effectiveTo),
          sql`${positionVersions.effectiveTo} >= ${input.today}`,
        ),
      ),
    );
  const targets = await ex
    .select()
    .from(scorecardTemplateTargets)
    .where(eq(scorecardTemplateTargets.orgId, orgId));
  const byDesignation = targets.find(
    (t) => t.designationId && t.designationId === version?.designationId,
  );
  const byGrade = targets.find((t) => t.gradeId && t.gradeId === version?.gradeId);
  for (const target of [byDesignation, byGrade]) {
    if (!target) continue;
    const found = await load(target.templateId);
    if (found) return found;
  }
  const [fallback] = await ex
    .select({ id: scorecardTemplates.id })
    .from(scorecardTemplates)
    .where(
      and(
        eq(scorecardTemplates.orgId, orgId),
        eq(scorecardTemplates.isDefault, true),
        eq(scorecardTemplates.active, true),
      ),
    );
  return fallback ? load(fallback.id) : null;
}

// ── settings ─────────────────────────────────────────────────────────────────────────────────────

function requireSettings(s: ScopedSession) {
  if (!hasPermission(s.actor, p['recruitment.interview.settings'])) throw new NotFoundError();
}

export interface ScorecardTemplateView {
  id: string;
  name: string;
  description: string | null;
  isDefault: boolean;
  active: boolean;
  scaleMin: number;
  scaleMax: number;
  scaleLabels: string[];
  competencies: { key: string; name: string; description: string }[];
  gradeIds: string[];
  designationIds: string[];
  usedBy: number;
}

export async function listScorecardTemplates(s: ScopedSession): Promise<{
  templates: ScorecardTemplateView[];
  grades: { id: string; name: string }[];
  designations: { id: string; name: string }[];
}> {
  if (
    !hasPermission(s.actor, p['recruitment.interview.settings']) &&
    !hasPermission(s.actor, p['recruitment.interview.read'])
  ) {
    throw new NotFoundError();
  }
  const orgId = s.actor.orgId;
  const templates = await s.tx
    .select()
    .from(scorecardTemplates)
    .where(eq(scorecardTemplates.orgId, orgId))
    .orderBy(asc(scorecardTemplates.name));
  const competencies = await s.tx
    .select()
    .from(scorecardCompetencies)
    .where(eq(scorecardCompetencies.orgId, orgId))
    .orderBy(asc(scorecardCompetencies.position));
  const targets = await s.tx
    .select()
    .from(scorecardTemplateTargets)
    .where(eq(scorecardTemplateTargets.orgId, orgId));
  const gradeRows = await s.tx
    .select({ id: grades.id, name: grades.label })
    .from(grades)
    .where(eq(grades.orgId, orgId))
    .orderBy(asc(grades.rank));
  const designationRows = await s.tx
    .select({ id: designations.id, name: designations.name })
    .from(designations)
    .where(and(eq(designations.orgId, orgId), eq(designations.active, true)))
    .orderBy(asc(designations.name));
  const usage = await s.tx
    .select({ id: interviewRounds.scorecardTemplateId, n: sql<number>`count(*)::int` })
    .from(interviewRounds)
    .where(and(eq(interviewRounds.orgId, orgId), eq(interviewRounds.active, true)))
    .groupBy(interviewRounds.scorecardTemplateId);
  const used = new Map(usage.map((u) => [u.id, u.n]));
  return {
    templates: templates.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      isDefault: t.isDefault,
      active: t.active,
      scaleMin: t.scaleMin,
      scaleMax: t.scaleMax,
      scaleLabels: t.scaleLabels,
      competencies: competencies
        .filter((c) => c.templateId === t.id)
        .map((c) => ({ key: c.key, name: c.name, description: c.description })),
      gradeIds: targets.filter((x) => x.templateId === t.id && x.gradeId).map((x) => x.gradeId!),
      designationIds: targets
        .filter((x) => x.templateId === t.id && x.designationId)
        .map((x) => x.designationId!),
      usedBy: used.get(t.id) ?? 0,
    })),
    grades: gradeRows,
    designations: designationRows,
  };
}

const competencySchema = z.object({
  key: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,39}$/)
    .optional(),
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(300).default(''),
});

export const scorecardTemplateSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(300).nullish(),
    isDefault: z.boolean().default(false),
    scaleMin: z.number().int().min(0).max(1).default(1),
    scaleMax: z.number().int().min(3).max(10).default(5),
    scaleLabels: z.array(z.string().trim().min(1).max(30)).max(10).default([]),
    competencies: z.array(competencySchema).min(1).max(12),
    gradeIds: z.array(z.uuid()).max(40).default([]),
    designationIds: z.array(z.uuid()).max(40).default([]),
  })
  .superRefine((v, ctx) => {
    const levels = v.scaleMax - v.scaleMin + 1;
    if (v.scaleLabels.length !== 0 && v.scaleLabels.length !== levels) {
      ctx.addIssue({ code: 'custom', path: ['scaleLabels'], message: 'labelCount' });
    }
    const names = v.competencies.map((c) => c.name.toLowerCase());
    if (new Set(names).size !== names.length) {
      ctx.addIssue({ code: 'custom', path: ['competencies'], message: 'duplicate' });
    }
  });
export type ScorecardTemplateInput = z.input<typeof scorecardTemplateSchema>;

const keyOf = (name: string, taken: Set<string>): string => {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .replace(/^[0-9]+/, '')
      .slice(0, 32) || 'competency';
  let key = base;
  for (let i = 2; taken.has(key); i += 1) key = `${base}_${i}`;
  taken.add(key);
  return key;
};

/** Creates or edits a template. Competency keys stay as given so old feedback still lines up. */
export async function saveScorecardTemplate(
  s: ScopedSession,
  id: string | null,
  raw: ScorecardTemplateInput,
): Promise<{ id: string }> {
  requireSettings(s);
  const parsed = scorecardTemplateSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(
      `errors.interviews.template.${parsed.error.issues[0]?.message ?? 'invalid'}`,
    );
  }
  const input = parsed.data;
  const orgId = s.actor.orgId;
  const values = {
    name: input.name,
    description: input.description ?? null,
    scaleMin: input.scaleMin,
    scaleMax: input.scaleMax,
    scaleLabels: input.scaleLabels,
    updatedBy: s.actor.userId,
  };
  if (input.isDefault) {
    await s.tx
      .update(scorecardTemplates)
      .set({ isDefault: false })
      .where(and(eq(scorecardTemplates.orgId, orgId), eq(scorecardTemplates.isDefault, true)));
  }
  let templateId = id;
  if (id) {
    const [row] = await s.tx
      .update(scorecardTemplates)
      .set({ ...values, isDefault: input.isDefault })
      .where(and(eq(scorecardTemplates.orgId, orgId), eq(scorecardTemplates.id, id)))
      .returning({ id: scorecardTemplates.id });
    if (!row) throw new NotFoundError();
  } else {
    const [row] = await s.tx
      .insert(scorecardTemplates)
      .values({ orgId, ...values, isDefault: input.isDefault, createdBy: s.actor.userId })
      .returning({ id: scorecardTemplates.id });
    templateId = row!.id;
  }
  const keys = new Set<string>();
  const withKeys = input.competencies.map((c) => ({
    ...c,
    key: c.key && !keys.has(c.key) ? (keys.add(c.key), c.key) : null,
  }));
  const competencies = withKeys.map((c) => ({ ...c, key: c.key ?? keyOf(c.name, keys) }));
  await s.tx.delete(scorecardCompetencies).where(eq(scorecardCompetencies.templateId, templateId!));
  await s.tx.insert(scorecardCompetencies).values(
    competencies.map((c, position) => ({
      orgId,
      templateId: templateId!,
      key: c.key,
      name: c.name,
      description: c.description,
      position,
    })),
  );
  await s.tx
    .delete(scorecardTemplateTargets)
    .where(eq(scorecardTemplateTargets.templateId, templateId!));
  // A grade or designation belongs to one template at a time: choosing it here takes it from another.
  if (input.gradeIds.length > 0) {
    await s.tx
      .delete(scorecardTemplateTargets)
      .where(
        and(
          eq(scorecardTemplateTargets.orgId, orgId),
          inArray(scorecardTemplateTargets.gradeId, input.gradeIds),
        ),
      );
  }
  if (input.designationIds.length > 0) {
    await s.tx
      .delete(scorecardTemplateTargets)
      .where(
        and(
          eq(scorecardTemplateTargets.orgId, orgId),
          inArray(scorecardTemplateTargets.designationId, input.designationIds),
        ),
      );
  }
  const targets = [
    ...input.gradeIds.map((gradeId) => ({ orgId, templateId: templateId!, gradeId })),
    ...input.designationIds.map((designationId) => ({
      orgId,
      templateId: templateId!,
      designationId,
    })),
  ];
  if (targets.length > 0) await s.tx.insert(scorecardTemplateTargets).values(targets);
  await s.audit({
    action: id ? 'recruitment.scorecard_template.update' : 'recruitment.scorecard_template.create',
    entityType: 'recruitment.scorecard_template',
    entityId: templateId!,
    after: { name: input.name, competencies: competencies.length, isDefault: input.isDefault },
  });
  return { id: templateId! };
}

export async function setScorecardTemplateActive(s: ScopedSession, id: string, active: boolean) {
  requireSettings(s);
  const [row] = await s.tx
    .update(scorecardTemplates)
    .set({ active, ...(active ? {} : { isDefault: false }), updatedBy: s.actor.userId })
    .where(and(eq(scorecardTemplates.orgId, s.actor.orgId), eq(scorecardTemplates.id, id)))
    .returning({ id: scorecardTemplates.id });
  if (!row) throw new NotFoundError();
  await s.audit({
    action: 'recruitment.scorecard_template.set_active',
    entityType: 'recruitment.scorecard_template',
    entityId: id,
    after: { active },
  });
}

/** Interviews already scheduled keep the copy they were given. This counts them for the settings screen. */
export async function interviewsUsingTemplate(
  s: ScopedSession,
  templateId: string,
): Promise<number> {
  const [row] = await s.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(interviews)
    .where(
      and(eq(interviews.orgId, s.actor.orgId), eq(interviews.scorecardTemplateId, templateId)),
    );
  return row?.n ?? 0;
}
