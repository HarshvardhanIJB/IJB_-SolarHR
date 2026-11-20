import { z } from 'zod';
import { and, desc, eq, exists, gte, inArray, sql, type SQL } from '@solarhr/db/orm';
import {
  applicationPipeline,
  applications,
  candidates,
  candidateTagLinks,
  talentPoolViews,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { hasPermission, NotFoundError, ValidationError } from '@solarhr/core';
import {
  applicationsOf,
  candidatesInScope,
  openDuplicateIds,
  tagsOf,
  toListItem,
  type CandidateListItem,
} from '../candidates/service';
import { readSettings } from '../extraction/service';
import { sendMessage } from '../messages/service';
import { forEachApplication, type BulkItemResult } from '../pipeline/service';
import { recruitmentPermissions as p } from '../permissions';
import { stageKinds } from '../pipeline/state';

/*
 * REC-11 The talent pool: past candidates, searchable. Whoever withdrew consent, or whose last
 * application is older than the retention period (a setting, not code), is left out of every
 * search and cannot be invited. Scope follows the department and entity of each application.
 */

export const poolFilterSchema = z.object({
  search: z.string().trim().max(120).optional(),
  skills: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
  minExperience: z.number().min(0).max(60).optional(),
  maxExperience: z.number().min(0).max(60).optional(),
  solar: z.enum(['any', 'yes', 'no']).default('any'),
  minSolarYears: z.number().min(0).max(60).optional(),
  location: z.string().trim().max(120).optional(),
  tagIds: z.array(z.uuid()).max(10).optional(),
  lastStageKind: z.enum(stageKinds).optional(),
  sourceTypeId: z.uuid().optional(),
  limit: z.number().int().min(1).max(100).default(50),
  offset: z.number().int().min(0).default(0),
});
export type PoolFilter = z.input<typeof poolFilterSchema>;
export type PoolFilterParsed = z.output<typeof poolFilterSchema>;

const escapeLike = (text: string) => text.replace(/[%_\\]/g, '\\$&');

function requirePool(s: ScopedSession) {
  if (!hasPermission(s.actor, p['recruitment.pool.read'])) throw new NotFoundError();
}

/** Who may appear in the pool at all: in scope, consent in place, within retention. */
async function poolVisibility(s: ScopedSession): Promise<SQL> {
  const settings = await readSettings(s.tx, s.actor.orgId);
  const months = settings.poolRetentionMonths;
  const recent =
    months === null
      ? undefined
      : exists(
          s.tx
            .select({ one: sql`1` })
            .from(applicationPipeline)
            .innerJoin(applications, eq(applications.id, applicationPipeline.applicationId))
            .where(
              and(
                eq(applicationPipeline.candidateId, candidates.id),
                gte(applications.submittedAt, sql`now() - make_interval(months => ${months})`),
              ),
            ),
        );
  return and(
    eq(candidates.orgId, s.actor.orgId),
    eq(candidates.status, 'active'),
    sql`${candidates.consentWithdrawnAt} is null`,
    await candidatesInScope(s, p['recruitment.pool.read']),
    recent,
  )!;
}

export interface PoolItem extends CandidateListItem {
  lastStageKind: string | null;
  lastAppliedAt: string | null;
  lastSource: string | null;
}

export async function searchPool(
  s: ScopedSession,
  raw: PoolFilter = {},
): Promise<{ items: PoolItem[]; total: number; retentionMonths: number | null }> {
  requirePool(s);
  const f = poolFilterSchema.parse(raw);
  const visible = await poolVisibility(s);
  const conditions: (SQL | undefined)[] = [visible];
  if (f.search) conditions.push(sql`${candidates.fullName} ilike ${`%${escapeLike(f.search)}%`}`);
  for (const skill of f.skills ?? []) {
    conditions.push(
      sql`exists (select 1 from unnest(${candidates.skills}) as sk where lower(sk) = lower(${skill}))`,
    );
  }
  if (f.minExperience !== undefined)
    conditions.push(sql`${candidates.totalExperienceYears} >= ${f.minExperience}`);
  if (f.maxExperience !== undefined)
    conditions.push(sql`${candidates.totalExperienceYears} <= ${f.maxExperience}`);
  if (f.solar === 'yes') conditions.push(eq(candidates.solarExperience, true));
  if (f.solar === 'no') conditions.push(eq(candidates.solarExperience, false));
  if (f.minSolarYears !== undefined)
    conditions.push(sql`${candidates.solarExperienceYears} >= ${f.minSolarYears}`);
  if (f.location)
    conditions.push(sql`${candidates.location} ilike ${`%${escapeLike(f.location)}%`}`);
  if (f.tagIds?.length) {
    conditions.push(
      exists(
        s.tx
          .select({ one: sql`1` })
          .from(candidateTagLinks)
          .where(
            and(
              eq(candidateTagLinks.candidateId, candidates.id),
              inArray(candidateTagLinks.tagId, f.tagIds),
            ),
          ),
      ),
    );
  }
  if (f.lastStageKind) {
    conditions.push(
      sql`(select os.kind from application_pipeline ap join applications a on a.id = ap.application_id join opening_stages os on os.id = ap.stage_id where ap.candidate_id = ${candidates.id} order by a.submitted_at desc limit 1) = ${f.lastStageKind}`,
    );
  }
  if (f.sourceTypeId) {
    conditions.push(
      exists(
        s.tx
          .select({ one: sql`1` })
          .from(applicationPipeline)
          .innerJoin(applications, eq(applications.id, applicationPipeline.applicationId))
          .where(
            and(
              eq(applicationPipeline.candidateId, candidates.id),
              eq(applications.sourceTypeId, f.sourceTypeId),
            ),
          ),
      ),
    );
  }
  const where = and(...conditions);
  const [rows, [count], settings] = await Promise.all([
    s.tx
      .select()
      .from(candidates)
      .where(where)
      .orderBy(desc(candidates.lastActivityAt), candidates.fullName)
      .limit(f.limit)
      .offset(f.offset),
    s.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(candidates)
      .where(where),
    readSettings(s.tx, s.actor.orgId),
  ]);
  const ids = rows.map((r) => r.id);
  const [apps, tags, dup] = await Promise.all([
    applicationsOf(s, ids),
    tagsOf(s, ids),
    openDuplicateIds(s, ids),
  ]);
  return {
    total: count?.n ?? 0,
    retentionMonths: settings.poolRetentionMonths,
    items: rows.map((row) => {
      const list = apps.get(row.id) ?? [];
      const last = list[0];
      return {
        ...toListItem(s, row, {
          applications: list,
          tags: tags.get(row.id) ?? [],
          duplicated: dup.has(row.id),
        }),
        lastStageKind: last?.stageKind ?? null,
        lastAppliedAt: last?.submittedAt ?? null,
        lastSource: last?.sourceName ?? null,
      };
    }),
  };
}

// ── saved views ──────────────────────────────────────────────────────────────────────────────────

export async function listPoolViews(s: ScopedSession) {
  requirePool(s);
  const rows = await s.tx
    .select()
    .from(talentPoolViews)
    .where(eq(talentPoolViews.orgId, s.actor.orgId))
    .orderBy(talentPoolViews.name);
  return rows
    .filter((v) => v.userId === s.actor.userId || v.shared)
    .map((v) => ({
      id: v.id,
      name: v.name,
      shared: v.shared,
      mine: v.userId === s.actor.userId,
      filters: v.filters,
    }));
}

export const viewSchema = z.object({
  name: z.string().trim().min(2).max(60),
  shared: z.boolean().default(false),
  filters: poolFilterSchema.omit({ limit: true, offset: true }),
});

export async function savePoolView(s: ScopedSession, raw: z.input<typeof viewSchema>) {
  requirePool(s);
  const input = viewSchema.parse(raw);
  const [row] = await s.tx
    .insert(talentPoolViews)
    .values({
      orgId: s.actor.orgId,
      userId: s.actor.userId!,
      name: input.name,
      shared: input.shared,
      filters: input.filters,
    })
    .onConflictDoUpdate({
      target: [talentPoolViews.orgId, talentPoolViews.userId, talentPoolViews.name],
      set: { shared: input.shared, filters: input.filters, updatedAt: new Date() },
    })
    .returning({ id: talentPoolViews.id });
  return { id: row!.id };
}

export async function deletePoolView(s: ScopedSession, id: string) {
  requirePool(s);
  const rows = await s.tx
    .delete(talentPoolViews)
    .where(
      and(
        eq(talentPoolViews.orgId, s.actor.orgId),
        eq(talentPoolViews.id, id),
        eq(talentPoolViews.userId, s.actor.userId!),
      ),
    )
    .returning({ id: talentPoolViews.id });
  if (rows.length === 0) throw new NotFoundError();
}

// ── invite to apply ──────────────────────────────────────────────────────────────────────────────

export const inviteSchema = z.object({
  candidateIds: z.array(z.uuid()).min(1).max(100),
  openingId: z.uuid(),
  templateId: z.uuid(),
});

/** Sends an invitation (a template with the opening's apply link) to pool candidates. One result per candidate. */
export async function inviteToApply(
  s: ScopedSession,
  raw: z.input<typeof inviteSchema>,
): Promise<BulkItemResult[]> {
  requirePool(s);
  if (!hasPermission(s.actor, p['recruitment.message.send'])) throw new NotFoundError();
  const input = inviteSchema.parse(raw);
  const eligible = new Set(
    (
      await s.tx
        .select({ id: candidates.id })
        .from(candidates)
        .where(and(await poolVisibility(s), inArray(candidates.id, input.candidateIds)))
    ).map((r) => r.id),
  );
  // `forEachApplication` is generic over ids: here the ids are candidate ids.
  return forEachApplication(s, input.candidateIds, async (inner, candidateId) => {
    if (!eligible.has(candidateId)) throw new ValidationError('errors.pipeline.pool.notEligible');
    await sendMessage(inner, {
      candidateId,
      templateId: input.templateId,
      openingId: input.openingId,
    });
  });
}
