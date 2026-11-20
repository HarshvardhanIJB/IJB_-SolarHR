import { z } from 'zod';
import { and, count, desc, eq, inArray } from '@solarhr/db/orm';
import {
  applications,
  departments,
  jobOpenings,
  locations,
  requisitions,
  sourceTypes,
  trackingLinks,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { recruitmentPermissions as p } from '../permissions';
import { openingsResource, requisitionsResource } from '../resources';
import { syncProposedSeat } from '../requisitions/service';
import { assertDate, randomRef, sessionToday, slugify } from '../util';
import { getJdVersion, jdFromPosition } from './jd';

type Row = typeof jobOpenings.$inferSelect;

const id = z.uuid();

export const employmentTypes = ['full_time', 'part_time', 'contract', 'internship'] as const;

export const openingContentSchema = z.object({
  publicTitle: z.string().trim().min(3).max(120),
  summary: z.string().trim().min(10).max(600),
  locationId: id.nullish(),
  locationLabel: z.string().trim().min(2).max(120),
  employmentType: z.enum(employmentTypes),
  experienceMinYears: z.number().int().min(0).max(60).nullish(),
  experienceMaxYears: z.number().int().min(0).max(60).nullish(),
  keyRequirements: z.array(z.string().trim().min(1).max(200)).max(12),
  closesOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullish(),
  showPay: z.boolean(),
  payText: z.string().trim().max(80).nullish(),
});
export type OpeningContent = z.infer<typeof openingContentSchema>;
export const openingPatchSchema = openingContentSchema.partial();
export type OpeningPatch = z.input<typeof openingPatchSchema>;

export const createOpeningSchema = z.object({
  requisitionId: id,
  /** Where the job description starts from. Default: the seat's own description, if it has one. */
  jd: z
    .discriminatedUnion('source', [
      z.object({ source: z.literal('template'), templateVersionId: id }),
      z.object({ source: z.literal('position') }),
      z.object({ source: z.literal('none') }),
    ])
    .optional(),
});
export type CreateOpeningInput = z.input<typeof createOpeningSchema>;

function assertExperience(min: number | null | undefined, max: number | null | undefined) {
  if (min != null && max != null && max < min) {
    throw new ValidationError('errors.recruitment.opening.badExperience');
  }
}

async function lockOpening(s: ScopedSession, openingId: string): Promise<Row> {
  const scope = await s.where(openingsResource, p['recruitment.opening.manage']);
  const [row] = await s.tx
    .select()
    .from(jobOpenings)
    .where(and(scope, eq(jobOpenings.id, openingId)))
    .limit(1)
    .for('update');
  if (!row) throw new NotFoundError();
  return row;
}

/** Creates the opening of an approved requisition (one requisition, one opening). */
export async function createOpening(s: ScopedSession, raw: CreateOpeningInput): Promise<Row> {
  const input = createOpeningSchema.parse(raw);
  let req = await s.get(requisitionsResource, input.requisitionId);
  const allowed = await s.allows(openingsResource, p['recruitment.opening.manage'], {
    orgId: req.orgId,
    departmentId: req.departmentId,
    legalEntityId: req.legalEntityId,
  });
  if (!allowed) throw new AccessDeniedError();
  if (req.state !== 'approved') {
    throw new ValidationError('errors.recruitment.opening.requisitionNotApproved');
  }
  if (!req.positionId) req = await syncProposedSeat(s, req);
  if (!req.positionId) throw new ValidationError('errors.recruitment.opening.seatNotReady');
  const [existing] = await s.tx
    .select({ id: jobOpenings.id })
    .from(jobOpenings)
    .where(eq(jobOpenings.requisitionId, req.id));
  if (existing) throw new ConflictError('errors.recruitment.opening.exists');

  let jd: {
    source: string | null;
    templateVersionId: string | null;
    summary: string;
    responsibilities: string[];
    requirements: string | null;
  } = {
    source: null,
    templateVersionId: null,
    summary: '',
    responsibilities: [],
    requirements: null,
  };
  const choice = input.jd ?? { source: 'position' as const };
  if (choice.source === 'template') {
    const v = await getJdVersion(s, choice.templateVersionId);
    jd = {
      source: `template:${v.templateName}:v${v.version}`,
      templateVersionId: v.id,
      summary: v.summary,
      responsibilities: v.responsibilities,
      requirements: v.requirements,
    };
  } else if (choice.source === 'position') {
    const fromSeat = await jdFromPosition(s, req.positionId);
    if (fromSeat) {
      jd = {
        source: `position:v${fromSeat.version}`,
        templateVersionId: null,
        summary: fromSeat.summary,
        responsibilities: fromSeat.responsibilities,
        requirements: fromSeat.requirements ?? null,
      };
    }
  }
  let locationLabel = '';
  if (req.locationId) {
    const [loc] = await s.tx
      .select({ name: locations.name })
      .from(locations)
      .where(and(eq(locations.orgId, s.actor.orgId), eq(locations.id, req.locationId)));
    locationLabel = loc?.name ?? '';
  }
  const opening = await s.create(openingsResource, {
    requisitionId: req.id,
    positionId: req.positionId,
    departmentId: req.departmentId,
    legalEntityId: req.legalEntityId,
    status: 'draft',
    publicTitle: req.title,
    summary: '',
    jdSource: jd.source,
    jdTemplateVersionId: jd.templateVersionId,
    jdSummary: jd.summary,
    jdResponsibilities: jd.responsibilities,
    jdRequirements: jd.requirements,
    keyRequirements: [],
    locationId: req.locationId,
    locationLabel,
    employmentType: 'full_time',
    showPay: false,
  });
  return opening;
}

/** Replaces the job description of a draft or unpublished opening with a library version or the seat's own. */
export async function applyJobDescription(
  s: ScopedSession,
  openingId: string,
  source: { source: 'template'; templateVersionId: string } | { source: 'position' },
): Promise<Row> {
  const row = await lockOpening(s, openingId);
  if (row.status === 'published' || row.status === 'closed') {
    throw new ConflictError('errors.recruitment.opening.frozen');
  }
  if (source.source === 'template') {
    const v = await getJdVersion(s, source.templateVersionId);
    return s.update(openingsResource, openingId, {
      jdSource: `template:${v.templateName}:v${v.version}`,
      jdTemplateVersionId: v.id,
      jdSummary: v.summary,
      jdResponsibilities: v.responsibilities,
      jdRequirements: v.requirements,
    });
  }
  const fromSeat = await jdFromPosition(s, row.positionId);
  if (!fromSeat) throw new ValidationError('errors.recruitment.opening.noSeatDescription');
  return s.update(openingsResource, openingId, {
    jdSource: `position:v${fromSeat.version}`,
    jdTemplateVersionId: null,
    jdSummary: fromSeat.summary,
    jdResponsibilities: fromSeat.responsibilities,
    jdRequirements: fromSeat.requirements ?? null,
  });
}

/**
 * Edits what candidates will see. A published opening is frozen apart from its closing date: take
 * it down first to change the text, so the page people applied from stays the page on record.
 */
export async function updateOpening(
  s: ScopedSession,
  openingId: string,
  raw: OpeningPatch,
): Promise<Row> {
  const patch = openingPatchSchema.parse(raw);
  const row = await lockOpening(s, openingId);
  if (row.status === 'closed') throw new ConflictError('errors.recruitment.opening.closed');
  if (row.status === 'published') {
    const keys = Object.keys(patch).filter((k) => k !== 'closesOn');
    if (keys.length > 0) throw new ConflictError('errors.recruitment.opening.frozen');
  }
  assertExperience(
    patch.experienceMinYears !== undefined ? patch.experienceMinYears : row.experienceMinYears,
    patch.experienceMaxYears !== undefined ? patch.experienceMaxYears : row.experienceMaxYears,
  );
  if (patch.closesOn) assertDate(patch.closesOn);
  if (patch.locationId) {
    const [loc] = await s.tx
      .select({ id: locations.id })
      .from(locations)
      .where(and(eq(locations.orgId, s.actor.orgId), eq(locations.id, patch.locationId)));
    if (!loc) throw new ValidationError('errors.recruitment.opening.unknownReference');
  }
  return s.update(openingsResource, openingId, patch as never);
}

async function uniqueSlug(s: ScopedSession, title: string): Promise<string> {
  const base = slugify(title);
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = `${base}-${randomRef(4)}`;
    const [taken] = await s.tx
      .select({ id: jobOpenings.id })
      .from(jobOpenings)
      .where(and(eq(jobOpenings.orgId, s.actor.orgId), eq(jobOpenings.slug, candidate)));
    if (!taken) return candidate;
  }
  throw new ConflictError('errors.recruitment.opening.slug');
}

/** What must be filled in before a page can go live. Pure, shared with the screen's checklist. */
export function publishBlockers(
  opening: Pick<
    Row,
    'summary' | 'publicTitle' | 'locationLabel' | 'jdSummary' | 'jdResponsibilities' | 'closesOn'
  >,
  today: string,
): string[] {
  const out: string[] = [];
  if (opening.publicTitle.trim().length < 3) out.push('title');
  if (opening.summary.trim().length < 10) out.push('summary');
  if (opening.jdSummary.trim().length === 0 && opening.jdResponsibilities.length === 0) {
    out.push('description');
  }
  if (opening.locationLabel.trim().length < 2) out.push('location');
  if (opening.closesOn && opening.closesOn < today) out.push('closesOn');
  return out;
}

export async function publishOpening(s: ScopedSession, openingId: string): Promise<Row> {
  const row = await lockOpening(s, openingId);
  if (row.status !== 'draft' && row.status !== 'unpublished') {
    throw new ConflictError('errors.recruitment.opening.badTransition');
  }
  const [req] = await s.tx
    .select({ state: requisitions.state })
    .from(requisitions)
    .where(eq(requisitions.id, row.requisitionId));
  if (req?.state !== 'approved') {
    throw new ValidationError('errors.recruitment.opening.requisitionNotApproved');
  }
  const blockers = publishBlockers(row, await sessionToday(s));
  if (blockers.length > 0) {
    throw new ValidationError('errors.recruitment.opening.incomplete', blockers.join(','));
  }
  const slug = row.slug ?? (await uniqueSlug(s, row.publicTitle));
  const [updated] = await s.tx
    .update(jobOpenings)
    .set({
      status: 'published',
      slug,
      publishedAt: row.publishedAt ?? new Date(),
      publishedBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .where(eq(jobOpenings.id, row.id))
    .returning();
  await s.audit({
    action: 'recruitment.opening.publish',
    entityType: 'recruitment.opening',
    entityId: row.id,
    before: { status: row.status },
    after: { status: 'published', slug },
    metadata: { requisitionId: row.requisitionId, jdSource: row.jdSource },
  });
  return updated!;
}

export async function unpublishOpening(s: ScopedSession, openingId: string): Promise<Row> {
  const row = await lockOpening(s, openingId);
  if (row.status !== 'published')
    throw new ConflictError('errors.recruitment.opening.badTransition');
  const [updated] = await s.tx
    .update(jobOpenings)
    .set({ status: 'unpublished', updatedBy: s.actor.userId })
    .where(eq(jobOpenings.id, row.id))
    .returning();
  await s.audit({
    action: 'recruitment.opening.unpublish',
    entityType: 'recruitment.opening',
    entityId: row.id,
    before: { status: 'published' },
    after: { status: 'unpublished' },
  });
  return updated!;
}

/** Closes an opening by hand (the requisition stays as it is). A reason is required. */
export async function closeOpening(
  s: ScopedSession,
  openingId: string,
  reason: string,
): Promise<Row> {
  const row = await lockOpening(s, openingId);
  if (row.status === 'closed') throw new ConflictError('errors.recruitment.opening.badTransition');
  const why = reason.trim();
  if (!why) throw new ValidationError('errors.recruitment.opening.reasonRequired');
  const [updated] = await s.tx
    .update(jobOpenings)
    .set({ status: 'closed', closedAt: new Date(), closeReason: why, updatedBy: s.actor.userId })
    .where(eq(jobOpenings.id, row.id))
    .returning();
  await s.audit({
    action: 'recruitment.opening.close',
    entityType: 'recruitment.opening',
    entityId: row.id,
    before: { status: row.status },
    after: { status: 'closed' },
    metadata: { reason: why },
  });
  return updated!;
}

// ── reading ──────────────────────────────────────────────────────────────────────────────────────

export interface OpeningView {
  id: string;
  requisitionId: string;
  requisitionNumber: string;
  positionId: string;
  departmentId: string;
  departmentName: string;
  status: Row['status'];
  /** `/careers/<slug>` once published at least once. */
  publicPath: string | null;
  /** Visible on the career page right now. */
  live: boolean;
  publicTitle: string;
  summary: string;
  jdSource: string | null;
  jdSummary: string;
  jdResponsibilities: string[];
  jdRequirements: string | null;
  keyRequirements: string[];
  locationId: string | null;
  locationLabel: string;
  employmentType: Row['employmentType'];
  experienceMinYears: number | null;
  experienceMaxYears: number | null;
  closesOn: string | null;
  showPay: boolean;
  payText: string | null;
  publishedAt: string | null;
  closedAt: string | null;
  closeReason: string | null;
  applicationCount: number;
  blockers: string[];
  trackingLinks: {
    id: string;
    label: string;
    ref: string;
    sourceTypeKey: string;
    sourceTypeName: string;
    active: boolean;
    path: string | null;
  }[];
}

export const isLive = (row: Pick<Row, 'status' | 'closesOn'>, today: string) =>
  row.status === 'published' && (row.closesOn === null || row.closesOn >= today);

async function toViews(s: ScopedSession, rows: Row[], withLinks: boolean): Promise<OpeningView[]> {
  if (rows.length === 0) return [];
  const orgId = s.actor.orgId;
  const today = await sessionToday(s);
  const ids = rows.map((r) => r.id);
  const reqs = new Map(
    (
      await s.tx
        .select({ id: requisitions.id, number: requisitions.number })
        .from(requisitions)
        .where(
          and(
            eq(requisitions.orgId, orgId),
            inArray(
              requisitions.id,
              rows.map((r) => r.requisitionId),
            ),
          ),
        )
    ).map((r) => [r.id, r.number]),
  );
  const depts = new Map(
    (
      await s.tx
        .select({ id: departments.id, name: departments.name })
        .from(departments)
        .where(eq(departments.orgId, orgId))
    ).map((d) => [d.id, d.name]),
  );
  const counts = new Map(
    (
      await s.tx
        .select({ openingId: applications.openingId, n: count() })
        .from(applications)
        .where(and(eq(applications.orgId, orgId), inArray(applications.openingId, ids)))
        .groupBy(applications.openingId)
    ).map((r) => [r.openingId, Number(r.n)]),
  );
  const links = withLinks
    ? await s.tx
        .select({
          id: trackingLinks.id,
          openingId: trackingLinks.openingId,
          label: trackingLinks.label,
          ref: trackingLinks.ref,
          active: trackingLinks.active,
          sourceTypeKey: sourceTypes.key,
          sourceTypeName: sourceTypes.name,
        })
        .from(trackingLinks)
        .innerJoin(sourceTypes, eq(sourceTypes.id, trackingLinks.sourceTypeId))
        .where(and(eq(trackingLinks.orgId, orgId), inArray(trackingLinks.openingId, ids)))
        .orderBy(trackingLinks.label)
    : [];
  return rows.map((row) => ({
    id: row.id,
    requisitionId: row.requisitionId,
    requisitionNumber: reqs.get(row.requisitionId) ?? '',
    positionId: row.positionId,
    departmentId: row.departmentId,
    departmentName: depts.get(row.departmentId) ?? '',
    status: row.status,
    publicPath: row.slug ? `/careers/${row.slug}` : null,
    live: isLive(row, today),
    publicTitle: row.publicTitle,
    summary: row.summary,
    jdSource: row.jdSource,
    jdSummary: row.jdSummary,
    jdResponsibilities: row.jdResponsibilities,
    jdRequirements: row.jdRequirements,
    keyRequirements: row.keyRequirements,
    locationId: row.locationId,
    locationLabel: row.locationLabel,
    employmentType: row.employmentType,
    experienceMinYears: row.experienceMinYears,
    experienceMaxYears: row.experienceMaxYears,
    closesOn: row.closesOn,
    showPay: row.showPay,
    payText: row.payText,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    closedAt: row.closedAt?.toISOString() ?? null,
    closeReason: row.closeReason,
    applicationCount: counts.get(row.id) ?? 0,
    blockers:
      row.status === 'draft' || row.status === 'unpublished' ? publishBlockers(row, today) : [],
    trackingLinks: links
      .filter((l) => l.openingId === row.id)
      .map((l) => ({
        id: l.id,
        label: l.label,
        ref: l.ref,
        sourceTypeKey: l.sourceTypeKey,
        sourceTypeName: l.sourceTypeName,
        active: l.active,
        path: row.slug ? `/careers/${row.slug}?src=${l.ref}` : null,
      })),
  }));
}

export async function listOpenings(
  s: ScopedSession,
  filter: { statuses?: Row['status'][] | undefined } = {},
): Promise<OpeningView[]> {
  const rows = await s.list(openingsResource, {
    where: filter.statuses?.length ? inArray(jobOpenings.status, filter.statuses) : undefined,
    orderBy: [desc(jobOpenings.createdAt)],
    limit: 500,
  });
  return toViews(s, rows, false);
}

export async function getOpening(s: ScopedSession, openingId: string): Promise<OpeningView> {
  const row = await s.get(openingsResource, openingId);
  return (await toViews(s, [row], true))[0]!;
}

/** The opening of a requisition, if one was made. */
export async function openingForRequisition(
  s: ScopedSession,
  requisitionId: string,
): Promise<OpeningView | null> {
  const [row] = await s.list(openingsResource, {
    where: eq(jobOpenings.requisitionId, requisitionId),
    limit: 1,
  });
  return row ? (await toViews(s, [row], true))[0]! : null;
}
