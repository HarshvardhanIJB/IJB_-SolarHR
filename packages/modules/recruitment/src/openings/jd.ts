import { z } from 'zod';
import { and, desc, eq, inArray } from '@solarhr/db/orm';
import { designations, jdTemplates, jdTemplateVersions } from '@solarhr/db';
import { ConflictError, NotFoundError, type ScopedSession } from '@solarhr/core';
import { getJobDescription } from '@solarhr/module-org';
import { jdTemplatesResource } from '../resources';

/*
 * REC-02 Job description library: reusable templates per role or designation. Each save is a new
 * version and versions are never edited (the database rejects it), so an opening that was
 * published from version 3 keeps exactly that text.
 */

export const jdContentSchema = z.object({
  summary: z.string().trim().min(10).max(2000),
  responsibilities: z.array(z.string().trim().min(1).max(500)).max(40),
  requirements: z.string().trim().max(2000).nullish(),
});
export type JdContent = z.infer<typeof jdContentSchema>;

export const createTemplateSchema = jdContentSchema.extend({
  name: z.string().trim().min(2).max(120),
  designationId: z.uuid().nullish(),
});
export type CreateTemplateInput = z.input<typeof createTemplateSchema>;

type VersionRow = typeof jdTemplateVersions.$inferSelect;

export interface JdVersionView {
  id: string;
  version: number;
  summary: string;
  responsibilities: string[];
  requirements: string | null;
  createdAt: string;
}

const toVersion = (row: VersionRow): JdVersionView => ({
  id: row.id,
  version: row.version,
  summary: row.summary,
  responsibilities: row.responsibilities,
  requirements: row.requirements,
  createdAt: row.createdAt.toISOString(),
});

export interface JdTemplateView {
  id: string;
  name: string;
  designationId: string | null;
  designationName: string | null;
  active: boolean;
  latest: JdVersionView | null;
  versionCount: number;
  updatedAt: string;
}

async function insertVersion(
  s: ScopedSession,
  templateId: string,
  content: JdContent,
): Promise<VersionRow> {
  // Serialise version numbers per template.
  await s.tx
    .select({ id: jdTemplates.id })
    .from(jdTemplates)
    .where(eq(jdTemplates.id, templateId))
    .for('update');
  const [latest] = await s.tx
    .select({ version: jdTemplateVersions.version })
    .from(jdTemplateVersions)
    .where(eq(jdTemplateVersions.templateId, templateId))
    .orderBy(desc(jdTemplateVersions.version))
    .limit(1);
  const [row] = await s.tx
    .insert(jdTemplateVersions)
    .values({
      orgId: s.actor.orgId,
      templateId,
      version: (latest?.version ?? 0) + 1,
      summary: content.summary,
      responsibilities: content.responsibilities,
      requirements: content.requirements?.trim() || null,
      createdBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'recruitment.jd.version',
    entityType: 'recruitment.jd_template',
    entityId: templateId,
    after: { version: row!.version, responsibilities: content.responsibilities.length },
  });
  return row!;
}

export async function createJdTemplate(
  s: ScopedSession,
  raw: CreateTemplateInput,
): Promise<JdTemplateView> {
  const input = createTemplateSchema.parse(raw);
  const [existing] = await s.list(jdTemplatesResource, {
    where: eq(jdTemplates.name, input.name),
    limit: 1,
  });
  if (existing) throw new ConflictError('errors.recruitment.jd.nameTaken');
  const template = await s.create(jdTemplatesResource, {
    name: input.name,
    designationId: input.designationId ?? null,
    active: true,
  });
  await insertVersion(s, template.id, input);
  return getJdTemplateView(s, template.id);
}

/** Saves the next version of a template (and optionally renames it or links a designation). */
export async function saveJdVersion(
  s: ScopedSession,
  templateId: string,
  raw: JdContent & { name?: string | undefined; designationId?: string | null | undefined },
): Promise<JdTemplateView> {
  const content = jdContentSchema.parse(raw);
  const template = await s.get(jdTemplatesResource, templateId);
  const changes: { name?: string; designationId?: string | null } = {};
  if (raw.name && raw.name.trim() !== template.name) changes.name = raw.name.trim();
  if (raw.designationId !== undefined) changes.designationId = raw.designationId;
  if (Object.keys(changes).length > 0) await s.update(jdTemplatesResource, templateId, changes);
  else await s.update(jdTemplatesResource, templateId, { active: template.active });
  await insertVersion(s, templateId, content);
  return getJdTemplateView(s, templateId);
}

export async function setJdTemplateActive(
  s: ScopedSession,
  templateId: string,
  active: boolean,
): Promise<void> {
  await s.update(jdTemplatesResource, templateId, { active });
}

async function viewsOf(
  s: ScopedSession,
  rows: (typeof jdTemplates.$inferSelect)[],
): Promise<JdTemplateView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const versions = await s.tx
    .select()
    .from(jdTemplateVersions)
    .where(
      and(eq(jdTemplateVersions.orgId, s.actor.orgId), inArray(jdTemplateVersions.templateId, ids)),
    )
    .orderBy(desc(jdTemplateVersions.version));
  const latest = new Map<string, VersionRow>();
  const counts = new Map<string, number>();
  for (const v of versions) {
    if (!latest.has(v.templateId)) latest.set(v.templateId, v);
    counts.set(v.templateId, (counts.get(v.templateId) ?? 0) + 1);
  }
  const desigIds = rows.map((r) => r.designationId).filter((v): v is string => Boolean(v));
  const names = new Map(
    (desigIds.length
      ? await s.tx
          .select({ id: designations.id, name: designations.name })
          .from(designations)
          .where(inArray(designations.id, desigIds))
      : []
    ).map((d) => [d.id, d.name]),
  );
  return rows.map((row) => {
    const v = latest.get(row.id);
    return {
      id: row.id,
      name: row.name,
      designationId: row.designationId,
      designationName: row.designationId ? (names.get(row.designationId) ?? null) : null,
      active: row.active,
      latest: v ? toVersion(v) : null,
      versionCount: counts.get(row.id) ?? 0,
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

async function getJdTemplateView(s: ScopedSession, templateId: string): Promise<JdTemplateView> {
  const row = await s.get(jdTemplatesResource, templateId);
  return (await viewsOf(s, [row]))[0]!;
}

export async function listJdTemplates(s: ScopedSession): Promise<JdTemplateView[]> {
  const rows = await s.list(jdTemplatesResource, { orderBy: [jdTemplates.name] });
  return viewsOf(s, rows);
}

export async function getJdTemplate(
  s: ScopedSession,
  templateId: string,
): Promise<{ template: JdTemplateView; versions: JdVersionView[] }> {
  const template = await getJdTemplateView(s, templateId);
  const rows = await s.tx
    .select()
    .from(jdTemplateVersions)
    .where(
      and(
        eq(jdTemplateVersions.orgId, s.actor.orgId),
        eq(jdTemplateVersions.templateId, templateId),
      ),
    )
    .orderBy(desc(jdTemplateVersions.version));
  return { template, versions: rows.map(toVersion) };
}

/** One template version by id (for an opening that is started from it). */
export async function getJdVersion(
  s: ScopedSession,
  versionId: string,
): Promise<VersionRow & { templateName: string }> {
  await s.get(jdTemplatesResource, (await versionTemplateId(s, versionId))!);
  const [row] = await s.tx
    .select({ v: jdTemplateVersions, name: jdTemplates.name })
    .from(jdTemplateVersions)
    .innerJoin(jdTemplates, eq(jdTemplates.id, jdTemplateVersions.templateId))
    .where(and(eq(jdTemplateVersions.orgId, s.actor.orgId), eq(jdTemplateVersions.id, versionId)));
  if (!row) throw new NotFoundError();
  return { ...row.v, templateName: row.name };
}

async function versionTemplateId(s: ScopedSession, versionId: string): Promise<string | null> {
  const [row] = await s.tx
    .select({ templateId: jdTemplateVersions.templateId })
    .from(jdTemplateVersions)
    .where(and(eq(jdTemplateVersions.orgId, s.actor.orgId), eq(jdTemplateVersions.id, versionId)));
  if (!row) throw new NotFoundError();
  return row.templateId;
}

/** The position's own description (WP-10), as a starting point for an opening. */
export async function jdFromPosition(
  s: ScopedSession,
  positionId: string,
): Promise<(JdContent & { version: number }) | null> {
  try {
    const { current } = await getJobDescription(s, positionId);
    if (!current) return null;
    return {
      summary: current.summary,
      responsibilities: current.responsibilities,
      requirements: current.requirements,
      version: current.version,
    };
  } catch {
    return null;
  }
}
