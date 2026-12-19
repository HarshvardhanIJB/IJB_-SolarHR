import { and, desc, eq, or, sql } from '@solarhr/db/orm';
import {
  departments,
  jobOpenings,
  orgs,
  requisitions,
  type Database,
  type Executor,
} from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import { orgToday } from '../util';

/*
 * What the public career page may see (REC-03). Everything here is an explicit allow-list: a
 * field that is not named in `PublicOpening` cannot reach a response, whatever the table gains
 * later. The internal budget, the requisition, the seat and anyone's details are never selected.
 */

export interface PublicOpening {
  slug: string;
  title: string;
  summary: string;
  department: string;
  location: string;
  employmentType: 'full_time' | 'part_time' | 'contract' | 'internship';
  experience: { min: number | null; max: number | null };
  keyRequirements: string[];
  description: { summary: string; responsibilities: string[]; requirements: string | null };
  closesOn: string | null;
  /** Shown only when HR switched pay on and typed a figure for candidates. */
  pay: string | null;
  publishedAt: string | null;
}

export interface PublicListing {
  openings: PublicOpening[];
  departments: string[];
  locations: string[];
}

export type PublicLookup =
  | { state: 'open'; opening: PublicOpening }
  | { state: 'closed'; title: string }
  | { state: 'missing' };

type Row = typeof jobOpenings.$inferSelect;

function present(row: Row, department: string): PublicOpening {
  return {
    slug: row.slug!,
    title: row.publicTitle,
    summary: row.summary,
    department,
    location: row.locationLabel,
    employmentType: row.employmentType,
    experience: { min: row.experienceMinYears, max: row.experienceMaxYears },
    keyRequirements: row.keyRequirements,
    description: {
      summary: row.jdSummary,
      responsibilities: row.jdResponsibilities,
      requirements: row.jdRequirements,
    },
    closesOn: row.closesOn,
    pay: row.showPay && row.payText ? row.payText : null,
    publishedAt: row.publishedAt?.toISOString() ?? null,
  };
}

/** Published, not past their closing date, and still backed by an approved requisition. */
function liveCondition(orgId: string, today: string) {
  return and(
    eq(jobOpenings.orgId, orgId),
    eq(jobOpenings.status, 'published'),
    sql`${jobOpenings.slug} is not null`,
    or(sql`${jobOpenings.closesOn} is null`, sql`${jobOpenings.closesOn} >= ${today}`),
    sql`exists (select 1 from ${requisitions} r where r.id = ${jobOpenings.requisitionId} and r.state = 'approved')`,
  );
}

export async function listPublicOpenings(
  db: Database,
  orgId: string,
  filter: PublicFilter = {},
): Promise<PublicListing> {
  return withScope(db, systemActor(orgId), (s) => publicOpeningsOn(s.tx, orgId, filter));
}

export interface PublicFilter {
  q?: string | undefined;
  department?: string | undefined;
  location?: string | undefined;
}

/**
 * The same list on a transaction the caller already has (the company page reads it beside its own
 * parts). It needs no permission and gives none: only what the career page shows everyone.
 */
export async function publicOpeningsOn(
  tx: Executor,
  orgId: string,
  filter: PublicFilter = {},
): Promise<PublicListing> {
  const today = await orgToday(tx, orgId);
  const rows = await tx
    .select({ o: jobOpenings, department: departments.name })
    .from(jobOpenings)
    .innerJoin(departments, eq(departments.id, jobOpenings.departmentId))
    .where(liveCondition(orgId, today))
    .orderBy(desc(jobOpenings.publishedAt));
  const all = rows.map((r) => present(r.o, r.department));
  const q = filter.q?.trim().toLowerCase();
  const openings = all.filter(
    (o) =>
      (!filter.department || o.department === filter.department) &&
      (!filter.location || o.location === filter.location) &&
      (!q ||
        [o.title, o.summary, o.department, o.location].some((text) =>
          text.toLowerCase().includes(q),
        )),
  );
  return {
    openings,
    departments: [...new Set(all.map((o) => o.department))].sort(),
    locations: [...new Set(all.map((o) => o.location))].sort(),
  };
}

/**
 * One page by its slug. A closed opening answers "closed" with its title only; drafts and
 * unpublished openings answer "missing", exactly like a slug that never existed.
 */
export async function getPublicOpening(
  db: Database,
  orgId: string,
  slug: string,
): Promise<PublicLookup> {
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) return { state: 'missing' };
  return withScope(db, systemActor(orgId), async (s) => {
    const today = await orgToday(s.tx, orgId);
    const [row] = await s.tx
      .select({ o: jobOpenings, department: departments.name })
      .from(jobOpenings)
      .innerJoin(departments, eq(departments.id, jobOpenings.departmentId))
      .where(and(eq(jobOpenings.orgId, orgId), eq(jobOpenings.slug, slug)));
    if (!row) return { state: 'missing' };
    const [live] = await s.tx
      .select({ id: jobOpenings.id })
      .from(jobOpenings)
      .where(and(liveCondition(orgId, today), eq(jobOpenings.id, row.o.id)));
    if (live) return { state: 'open', opening: present(row.o, row.department) };
    const expired =
      row.o.status === 'published' && row.o.closesOn !== null && row.o.closesOn < today;
    if (row.o.status === 'closed' || expired) return { state: 'closed', title: row.o.publicTitle };
    return { state: 'missing' };
  });
}

/** The organisation's name for the page header. */
export async function getCareerBrand(db: Database, orgId: string): Promise<{ name: string }> {
  return withScope(db, systemActor(orgId), async (s) => {
    const [org] = await s.tx.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, orgId));
    return { name: org?.name ?? '' };
  });
}

/**
 * The department and entity of a live opening, so an uploaded resume can be filed where the
 * hiring team's scope reaches it. Server use only: it is never part of a public response.
 */
export async function openingScopeBySlug(
  db: Database,
  orgId: string,
  slug: string,
): Promise<{ departmentId: string; legalEntityId: string | null } | null> {
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) return null;
  return withScope(db, systemActor(orgId), async (s) => {
    const today = await orgToday(s.tx, orgId);
    const [row] = await s.tx
      .select({ departmentId: jobOpenings.departmentId, legalEntityId: jobOpenings.legalEntityId })
      .from(jobOpenings)
      .where(and(liveCondition(orgId, today), eq(jobOpenings.slug, slug)));
    return row ?? null;
  });
}
