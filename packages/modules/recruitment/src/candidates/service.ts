import { z } from 'zod';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from '@solarhr/db/orm';
import {
  applicationPipeline,
  applications,
  applicationStageEvents,
  candidateDuplicates,
  candidateMerges,
  candidateMessages,
  candidateNotes,
  candidates,
  candidateTagLinks,
  candidateTags,
  jobOpenings,
  notificationDeliveries,
  openingStages,
  rejectionReasons,
  rolePermissions,
  roleAssignments,
  roles,
  sourceTypes,
  users,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  getFieldCipher,
  hasPermission,
  notify,
  NotFoundError,
  ScopedSession,
  SensitiveContentError,
  ValidationError,
} from '@solarhr/core';
import { getApplication, type ApplicationView } from '../applications/service';
import { maskEmail, maskPhone } from '../applications/validate';
import { fieldValueSchemas, parseFieldValue, type ExtractionFieldKey } from '../extraction/schema';
import { asKind } from '../pipeline/internal';
import { backfillPlacements } from '../pipeline/internal';
import { recruitmentPermissions as p } from '../permissions';
import { applicationsCandidateResource, applicationsResource } from '../resources';
import { sessionToday } from '../util';
import { candidateEvents } from './events';
import { orderedPair } from './matching';
import { applyProfileFields, profileView, type ProfileFields } from './profile';
import { familyIds, rootCandidate } from './resolve';

type CandidateRow = typeof candidates.$inferSelect;

const canSeeContact = (s: ScopedSession) =>
  hasPermission(s.actor, p['recruitment.application.contact.read']);

// ── scope ────────────────────────────────────────────────────────────────────────────────────────

/**
 * A candidate is in scope when at least one of their applications is (the department and entity
 * copied onto each application decide). The condition correlates with the `candidates` table.
 */
export async function candidatesInScope(
  s: ScopedSession,
  permission: string,
  extra?: SQL,
): Promise<SQL> {
  const scope = await s.where(applicationsResource, permission);
  return exists(
    s.tx
      .select({ one: sql`1` })
      .from(applicationPipeline)
      .innerJoin(applications, eq(applications.id, applicationPipeline.applicationId))
      .where(and(eq(applicationPipeline.candidateId, candidates.id), scope, extra)),
  );
}

/** The surviving candidate for `id`, with everything merged into it, or NotFound outside the viewer's scope. */
export async function loadCandidate(
  s: ScopedSession,
  id: string,
  permission: string = p['recruitment.application.read'],
): Promise<{ row: CandidateRow; family: string[] }> {
  const orgId = s.actor.orgId;
  const [found] = await s.tx
    .select()
    .from(candidates)
    .where(and(eq(candidates.orgId, orgId), eq(candidates.id, id)));
  if (!found) throw new NotFoundError();
  const row = await rootCandidate(s.tx, orgId, found);
  const [visible] = await s.tx
    .select({ id: candidates.id })
    .from(candidates)
    .where(and(eq(candidates.id, row.id), await candidatesInScope(s, permission)));
  if (!visible) throw new NotFoundError();
  return { row, family: await familyIds(s.tx, orgId, row.id) };
}

// ── lists ────────────────────────────────────────────────────────────────────────────────────────

export interface CandidateApplicationSummary {
  id: string;
  number: string;
  openingId: string;
  openingTitle: string;
  stageName: string;
  stageKind: ReturnType<typeof asKind>;
  submittedAt: string;
  sourceName: string;
}

export interface CandidateListItem {
  id: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  contactMasked: boolean;
  location: string | null;
  totalExperienceYears: number | null;
  solarExperience: boolean | null;
  skills: string[];
  tags: { id: string; name: string; tint: number | null }[];
  applications: CandidateApplicationSummary[];
  lastActivityAt: string;
  possibleDuplicate: boolean;
  consentWithdrawn: boolean;
}

export const candidateFilterSchema = z.object({
  search: z.string().trim().max(120).optional(),
  tagId: z.uuid().optional(),
  stageKind: z.string().max(20).optional(),
  openingId: z.uuid().optional(),
  limit: z.number().int().min(1).max(200).default(100),
  offset: z.number().int().min(0).default(0),
});
export type CandidateFilter = z.input<typeof candidateFilterSchema>;

const escapeLike = (text: string) => text.replace(/[%_\\]/g, '\\$&');

/** Applications of candidates in scope, newest first (scope applies to each application). */
export async function applicationsOf(
  s: ScopedSession,
  candidateIds: string[],
): Promise<Map<string, CandidateApplicationSummary[]>> {
  const out = new Map<string, CandidateApplicationSummary[]>();
  if (candidateIds.length === 0) return out;
  const scope = await s.where(applicationsResource, p['recruitment.application.read']);
  const rows = await s.tx
    .select({
      candidateId: applicationPipeline.candidateId,
      id: applications.id,
      number: applications.number,
      openingId: applications.openingId,
      openingTitle: jobOpenings.publicTitle,
      stageName: openingStages.name,
      stageKind: openingStages.kind,
      submittedAt: applications.submittedAt,
      sourceName: sourceTypes.name,
    })
    .from(applicationPipeline)
    .innerJoin(applications, eq(applications.id, applicationPipeline.applicationId))
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .innerJoin(openingStages, eq(openingStages.id, applicationPipeline.stageId))
    .innerJoin(sourceTypes, eq(sourceTypes.id, applications.sourceTypeId))
    .where(and(scope, inArray(applicationPipeline.candidateId, candidateIds)))
    .orderBy(desc(applications.submittedAt));
  for (const r of rows) {
    const list = out.get(r.candidateId) ?? [];
    list.push({
      id: r.id,
      number: r.number,
      openingId: r.openingId,
      openingTitle: r.openingTitle,
      stageName: r.stageName,
      stageKind: asKind(r.stageKind),
      submittedAt: r.submittedAt.toISOString(),
      sourceName: r.sourceName,
    });
    out.set(r.candidateId, list);
  }
  return out;
}

export async function tagsOf(s: ScopedSession, candidateIds: string[]) {
  const map = new Map<string, { id: string; name: string; tint: number | null }[]>();
  if (candidateIds.length === 0) return map;
  const rows = await s.tx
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
        eq(candidateTagLinks.orgId, s.actor.orgId),
        inArray(candidateTagLinks.candidateId, candidateIds),
        eq(candidateTags.active, true),
      ),
    )
    .orderBy(asc(candidateTags.name));
  for (const r of rows) {
    const list = map.get(r.candidateId) ?? [];
    list.push({ id: r.id, name: r.name, tint: r.tint });
    map.set(r.candidateId, list);
  }
  return map;
}

export function toListItem(
  s: ScopedSession,
  row: CandidateRow,
  extra: {
    applications: CandidateApplicationSummary[];
    tags: CandidateListItem['tags'];
    duplicated: boolean;
  },
): CandidateListItem {
  const open = canSeeContact(s);
  return {
    id: row.id,
    fullName: row.fullName,
    phone: row.phone === null ? null : open ? row.phone : maskPhone(row.phone),
    email: row.email === null ? null : open ? row.email : maskEmail(row.email),
    contactMasked: !open,
    location: row.location,
    totalExperienceYears:
      row.totalExperienceYears === null ? null : Number(row.totalExperienceYears),
    solarExperience: row.solarExperience,
    skills: row.skills,
    tags: extra.tags,
    applications: extra.applications,
    lastActivityAt: row.lastActivityAt.toISOString(),
    possibleDuplicate: extra.duplicated,
    consentWithdrawn: row.consentWithdrawnAt !== null,
  };
}

export async function openDuplicateIds(s: ScopedSession, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await s.tx
    .select({ a: candidateDuplicates.candidateAId, b: candidateDuplicates.candidateBId })
    .from(candidateDuplicates)
    .where(
      and(
        eq(candidateDuplicates.orgId, s.actor.orgId),
        eq(candidateDuplicates.status, 'open'),
        or(
          inArray(candidateDuplicates.candidateAId, ids),
          inArray(candidateDuplicates.candidateBId, ids),
        ),
      ),
    );
  return new Set(rows.flatMap((r) => [r.a, r.b]));
}

/** Candidates the viewer may see, newest activity first; phone and e-mail masked without the contact permission. */
export async function listCandidates(
  s: ScopedSession,
  raw: CandidateFilter = {},
): Promise<{ items: CandidateListItem[]; total: number }> {
  const filter = candidateFilterSchema.parse(raw);
  const orgId = s.actor.orgId;
  if (!hasPermission(s.actor, p['recruitment.application.read'])) throw new AccessDeniedError();
  await backfillPlacements(s.tx, orgId);
  const stageCondition = filter.stageKind
    ? exists(
        s.tx
          .select({ one: sql`1` })
          .from(openingStages)
          .where(
            and(
              eq(openingStages.id, applicationPipeline.stageId),
              eq(openingStages.kind, filter.stageKind),
            ),
          ),
      )
    : undefined;
  const extra = and(
    filter.openingId ? eq(applications.openingId, filter.openingId) : undefined,
    stageCondition,
  );
  const search = filter.search ? `%${escapeLike(filter.search)}%` : null;
  const where = and(
    eq(candidates.orgId, orgId),
    eq(candidates.status, 'active'),
    await candidatesInScope(s, p['recruitment.application.read'], extra),
    search ? sql`${candidates.fullName} ilike ${search}` : undefined,
    filter.tagId
      ? exists(
          s.tx
            .select({ one: sql`1` })
            .from(candidateTagLinks)
            .where(
              and(
                eq(candidateTagLinks.candidateId, candidates.id),
                eq(candidateTagLinks.tagId, filter.tagId),
              ),
            ),
        )
      : undefined,
  );
  const rows = await s.tx
    .select()
    .from(candidates)
    .where(where)
    .orderBy(desc(candidates.lastActivityAt), asc(candidates.fullName))
    .limit(filter.limit)
    .offset(filter.offset);
  const [count] = await s.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(candidates)
    .where(where);
  const ids = rows.map((r) => r.id);
  const apps = await applicationsOf(s, ids);
  const tags = await tagsOf(s, ids);
  const dup = await openDuplicateIds(s, ids);
  return {
    total: count?.n ?? 0,
    items: rows.map((row) =>
      toListItem(s, row, {
        applications: apps.get(row.id) ?? [],
        tags: tags.get(row.id) ?? [],
        duplicated: dup.has(row.id),
      }),
    ),
  };
}

// ── profile ──────────────────────────────────────────────────────────────────────────────────────

export interface DuplicateView {
  id: string;
  reason: string;
  score: number;
  other: { id: string; fullName: string } | null;
}

export async function duplicatesOf(
  s: ScopedSession,
  candidateId: string,
): Promise<DuplicateView[]> {
  const rows = await s.tx
    .select()
    .from(candidateDuplicates)
    .where(
      and(
        eq(candidateDuplicates.orgId, s.actor.orgId),
        eq(candidateDuplicates.status, 'open'),
        or(
          eq(candidateDuplicates.candidateAId, candidateId),
          eq(candidateDuplicates.candidateBId, candidateId),
        ),
      ),
    )
    .orderBy(desc(candidateDuplicates.score));
  const out: DuplicateView[] = [];
  for (const d of rows) {
    const otherId = d.candidateAId === candidateId ? d.candidateBId : d.candidateAId;
    // The other candidate's name is shown only when they are in the viewer's scope too.
    const [other] = await s.tx
      .select({ id: candidates.id, fullName: candidates.fullName })
      .from(candidates)
      .where(
        and(
          eq(candidates.id, otherId),
          eq(candidates.status, 'active'),
          await candidatesInScope(s, p['recruitment.application.read']),
        ),
      );
    if (other) out.push({ id: d.id, reason: d.reason, score: d.score, other });
  }
  return out;
}

export interface CandidateProfileView {
  candidate: CandidateListItem & {
    hasAccount: boolean;
    consentWithdrawnAt: string | null;
  };
  profile: ReturnType<typeof profileView>;
  applications: ApplicationView[];
  duplicates: DuplicateView[];
  can: {
    manage: boolean;
    message: boolean;
    move: boolean;
    contact: boolean;
  };
}

export async function getCandidateRecord(
  s: ScopedSession,
  candidateId: string,
): Promise<CandidateProfileView> {
  const { row } = await loadCandidate(s, candidateId);
  const summaries = (await applicationsOf(s, [row.id])).get(row.id) ?? [];
  const tags = await tagsOf(s, [row.id]);
  const dup = await duplicatesOf(s, row.id);
  const views: ApplicationView[] = [];
  for (const a of summaries) views.push(await getApplication(s, a.id));
  return {
    candidate: {
      ...toListItem(s, row, {
        applications: summaries,
        tags: tags.get(row.id) ?? [],
        duplicated: dup.length > 0,
      }),
      hasAccount: row.userId !== null,
      consentWithdrawnAt: row.consentWithdrawnAt?.toISOString() ?? null,
    },
    profile: profileView(row),
    applications: views,
    duplicates: dup,
    can: {
      manage: hasPermission(s.actor, p['recruitment.candidate.manage']),
      message: hasPermission(s.actor, p['recruitment.message.send']),
      move: hasPermission(s.actor, p['recruitment.pipeline.manage']),
      contact: canSeeContact(s),
    },
  };
}

// ── timeline ─────────────────────────────────────────────────────────────────────────────────────

export type TimelineItem = {
  id: string;
  at: string;
  kind: 'application' | 'stage' | 'message' | 'note' | 'merge' | 'consent';
  title: string;
  detail?: string | undefined;
  /** For stage moves and messages: machine data the screen translates. */
  data?: Record<string, string | number | null> | undefined;
  actorName?: string | null | undefined;
};

export async function getCandidateTimeline(
  s: ScopedSession,
  candidateId: string,
): Promise<TimelineItem[]> {
  const { row, family } = await loadCandidate(s, candidateId);
  const orgId = s.actor.orgId;
  const scope = await s.where(applicationsResource, p['recruitment.application.read']);
  const apps = await s.tx
    .select({ a: applications, title: jobOpenings.publicTitle })
    .from(applicationPipeline)
    .innerJoin(applications, eq(applications.id, applicationPipeline.applicationId))
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .where(and(scope, eq(applicationPipeline.candidateId, row.id)));
  const appIds = apps.map((a) => a.a.id);
  const titleOf = new Map(apps.map((a) => [a.a.id, a.title]));
  const numberOf = new Map(apps.map((a) => [a.a.id, a.a.number]));

  const events = appIds.length
    ? await s.tx
        .select({ e: applicationStageEvents, reason: rejectionReasons.name })
        .from(applicationStageEvents)
        .leftJoin(rejectionReasons, eq(rejectionReasons.id, applicationStageEvents.reasonId))
        .where(
          and(
            eq(applicationStageEvents.orgId, orgId),
            inArray(applicationStageEvents.applicationId, appIds),
          ),
        )
        // Newest first, so that moves of one instant keep that order in the timeline below.
        .orderBy(desc(applicationStageEvents.createdAt), desc(applicationStageEvents.seq))
    : [];
  const messages = await s.tx
    .select({ m: candidateMessages, status: notificationDeliveries.status })
    .from(candidateMessages)
    .leftJoin(notificationDeliveries, eq(notificationDeliveries.id, candidateMessages.deliveryId))
    .where(and(eq(candidateMessages.orgId, orgId), inArray(candidateMessages.candidateId, family)));
  const notes = await s.tx
    .select({ n: candidateNotes, author: users.name })
    .from(candidateNotes)
    .leftJoin(users, eq(users.id, candidateNotes.authorUserId))
    .where(and(eq(candidateNotes.orgId, orgId), inArray(candidateNotes.candidateId, family)));
  const merges = await s.tx
    .select()
    .from(candidateMerges)
    .where(and(eq(candidateMerges.orgId, orgId), eq(candidateMerges.intoCandidateId, row.id)));
  const actorIds = [...new Set(events.map((e) => e.e.actorUserId).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  if (actorIds.length) {
    for (const u of await s.tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, actorIds))) {
      names.set(u.id, u.name);
    }
  }
  const items: TimelineItem[] = [];
  for (const { a, title } of apps) {
    items.push({
      id: `app:${a.id}`,
      at: a.submittedAt.toISOString(),
      kind: 'application',
      title,
      data: { number: a.number, openingTitle: title },
    });
  }
  for (const { e, reason } of events) {
    if (e.via === 'system' && e.fromStageId === null) continue; // the first placement is the application itself
    items.push({
      id: `stage:${e.id}`,
      at: e.createdAt.toISOString(),
      kind: 'stage',
      title: titleOf.get(e.applicationId) ?? '',
      ...(e.note ? { detail: e.note } : {}),
      data: {
        number: numberOf.get(e.applicationId) ?? '',
        openingTitle: titleOf.get(e.applicationId) ?? '',
        from: e.fromName,
        to: e.toName,
        toKind: e.toKind,
        reason: reason ?? null,
        via: e.via,
      },
      actorName: e.actorUserId ? (names.get(e.actorUserId) ?? null) : null,
    });
  }
  for (const { m, status } of messages) {
    items.push({
      id: `msg:${m.id}`,
      at: m.createdAt.toISOString(),
      kind: 'message',
      title: m.subject ?? '',
      detail: m.body,
      data: {
        channel: m.channel,
        purpose: m.purpose,
        destination: m.destinationMasked,
        // queued · sent · failed · skipped
        state: m.skippedReason ? 'skipped' : status === 'dispatched' || !status ? 'queued' : status,
        skippedReason: m.skippedReason,
      },
    });
  }
  for (const { n, author } of notes) {
    items.push({
      id: `note:${n.id}`,
      at: n.createdAt.toISOString(),
      kind: 'note',
      title: '',
      detail: n.body,
      actorName: author,
      data: { applicationNumber: n.applicationId ? (numberOf.get(n.applicationId) ?? null) : null },
    });
  }
  for (const m of merges) {
    items.push({
      id: `merge:${m.id}`,
      at: m.createdAt.toISOString(),
      kind: 'merge',
      title: '',
      data: { count: m.applicationIds.length },
    });
  }
  if (row.consentWithdrawnAt) {
    items.push({
      id: `consent:${row.id}`,
      at: row.consentWithdrawnAt.toISOString(),
      kind: 'consent',
      title: '',
    });
  }
  // Newest first. In one instant, what follows from something stands above it: an application, then
  // its moves, then what was written about them.
  const after = { application: 0, stage: 1, note: 2, message: 2, merge: 3, consent: 3 };
  return items.sort((x, y) => y.at.localeCompare(x.at) || after[y.kind] - after[x.kind]);
}

// ── notes with @mentions ─────────────────────────────────────────────────────────────────────────

/** `@[Name](user:<uuid>)` is how a mention is stored in a note; the screen renders the name. */
const MENTION = /@\[([^\]]{1,80})\]\(user:([0-9a-f-]{36})\)/g;

export function mentionIdsOf(body: string): string[] {
  return [...new Set([...body.matchAll(MENTION)].map((m) => m[2]!))];
}

/** Staff who hold the read permission for one of the departments, or org-wide (for mentions). */
async function staffWhoCanRead(
  ex: Executor,
  orgId: string,
  departmentIds: string[],
  today: string,
): Promise<{ id: string; name: string }[]> {
  const rows = await ex
    .select({ id: users.id, name: users.name })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        eq(users.userType, 'staff'),
        eq(users.status, 'active'),
        inArray(rolePermissions.permission, [
          p['recruitment.application.read'],
          'recruitment.*',
          '*',
        ]),
        lte(roleAssignments.effectiveFrom, today),
        or(isNull(roleAssignments.effectiveTo), sql`${roleAssignments.effectiveTo} >= ${today}`),
        or(
          eq(roleAssignments.scopeType, 'all'),
          and(
            eq(roleAssignments.scopeType, 'department'),
            departmentIds.length ? inArray(roleAssignments.scopeRef, departmentIds) : sql`false`,
          ),
          eq(roleAssignments.scopeType, 'entity'),
        ),
      ),
    )
    .orderBy(asc(users.name));
  const seen = new Set<string>();
  return rows.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
}

/** People who can be mentioned on a candidate: staff who can read candidates like this one. */
export async function listMentionable(s: ScopedSession, candidateId: string) {
  const { row } = await loadCandidate(s, candidateId);
  const scope = await s.where(applicationsResource, p['recruitment.application.read']);
  const depts = await s.tx
    .selectDistinct({ id: applications.departmentId })
    .from(applicationPipeline)
    .innerJoin(applications, eq(applications.id, applicationPipeline.applicationId))
    .where(and(scope, eq(applicationPipeline.candidateId, row.id)));
  const people = await staffWhoCanRead(
    s.tx,
    s.actor.orgId,
    depts.map((d) => d.id),
    await sessionToday(s),
  );
  return people.filter((u) => u.id !== s.actor.userId);
}

export const noteSchema = z.object({
  candidateId: z.uuid(),
  body: z.string().trim().min(1).max(4000),
  applicationId: z.uuid().optional(),
});

export async function addNote(s: ScopedSession, raw: z.input<typeof noteSchema>) {
  const input = noteSchema.parse(raw);
  const { row } = await loadCandidate(s, input.candidateId, p['recruitment.candidate.manage']);
  if (input.applicationId) {
    const scope = await s.where(applicationsResource, p['recruitment.application.read']);
    const [ok] = await s.tx
      .select({ id: applications.id })
      .from(applicationPipeline)
      .innerJoin(applications, eq(applications.id, applicationPipeline.applicationId))
      .where(
        and(
          scope,
          eq(applications.id, input.applicationId),
          eq(applicationPipeline.candidateId, row.id),
        ),
      );
    if (!ok) throw new NotFoundError();
  }
  const mentionable = new Map((await listMentionable(s, row.id)).map((u) => [u.id, u]));
  const mentions = mentionIdsOf(input.body).filter((id) => mentionable.has(id));
  const [note] = await s.tx
    .insert(candidateNotes)
    .values({
      orgId: s.actor.orgId,
      candidateId: row.id,
      applicationId: input.applicationId ?? null,
      body: input.body,
      mentions,
      createdAt: new Date(),
      authorUserId: s.actor.userId!,
    })
    .returning();
  await s.tx
    .update(candidates)
    .set({ lastActivityAt: sql`now()` })
    .where(eq(candidates.id, row.id));
  await s.audit({
    action: 'recruitment.candidate.note',
    entityType: 'recruitment.candidate',
    entityId: row.id,
    after: { noteId: note!.id, mentions: mentions.length },
  });
  if (mentions.length > 0) {
    const [author] = await s.tx
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, s.actor.userId!));
    const vars = { authorName: author?.name ?? '', candidateName: row.fullName };
    const link = { path: `/staff/hiring/candidates/${row.id}` };
    try {
      await s.tx.transaction((inner) =>
        notify(new ScopedSession(inner, s.actor, getFieldCipher()), {
          event: candidateEvents.mentioned,
          recipients: mentions,
          vars,
          link,
        }),
      );
    } catch (error) {
      if (!(error instanceof SensitiveContentError)) throw error;
      await notify(s, {
        event: candidateEvents.mentioned,
        recipients: mentions,
        vars: { ...vars, candidateName: 'a candidate' },
        link,
      });
    }
  }
  return { id: note!.id, mentions };
}

// ── tags ─────────────────────────────────────────────────────────────────────────────────────────

export async function listTags(s: ScopedSession, opts: { all?: boolean | undefined } = {}) {
  if (!hasPermission(s.actor, p['recruitment.application.read'])) throw new NotFoundError();
  const rows = await s.tx
    .select()
    .from(candidateTags)
    .where(
      and(
        eq(candidateTags.orgId, s.actor.orgId),
        opts.all ? undefined : eq(candidateTags.active, true),
      ),
    )
    .orderBy(asc(candidateTags.name));
  return rows.map((t) => ({ id: t.id, name: t.name, tint: t.tint, active: t.active }));
}

export const tagSchema = z.object({
  name: z.string().trim().min(2).max(40),
  tint: z.number().int().min(1).max(8).nullish(),
});

export async function saveTag(s: ScopedSession, id: string | null, raw: z.input<typeof tagSchema>) {
  if (!hasPermission(s.actor, p['recruitment.pipeline.settings'])) throw new NotFoundError();
  const input = tagSchema.parse(raw);
  try {
    if (id) {
      const [row] = await s.tx
        .update(candidateTags)
        .set({ name: input.name, tint: input.tint ?? null })
        .where(and(eq(candidateTags.orgId, s.actor.orgId), eq(candidateTags.id, id)))
        .returning();
      if (!row) throw new NotFoundError();
      await s.audit({
        action: 'recruitment.candidate_tag.update',
        entityType: 'recruitment.candidate_tag',
        entityId: id,
        after: { name: input.name },
      });
      return { id };
    }
    const [row] = await s.tx
      .insert(candidateTags)
      .values({
        orgId: s.actor.orgId,
        name: input.name,
        tint: input.tint ?? null,
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      })
      .returning();
    await s.audit({
      action: 'recruitment.candidate_tag.create',
      entityType: 'recruitment.candidate_tag',
      entityId: row!.id,
      after: { name: input.name },
    });
    return { id: row!.id };
  } catch (error) {
    if (
      error instanceof Error &&
      /candidate_tags_uq|duplicate key/.test(String(error.cause ?? error.message))
    ) {
      throw new ConflictError('errors.pipeline.tagName');
    }
    throw error;
  }
}

export async function setTagActive(s: ScopedSession, id: string, active: boolean) {
  if (!hasPermission(s.actor, p['recruitment.pipeline.settings'])) throw new NotFoundError();
  const [row] = await s.tx
    .update(candidateTags)
    .set({ active })
    .where(and(eq(candidateTags.orgId, s.actor.orgId), eq(candidateTags.id, id)))
    .returning();
  if (!row) throw new NotFoundError();
  await s.audit({
    action: 'recruitment.candidate_tag.set_active',
    entityType: 'recruitment.candidate_tag',
    entityId: id,
    after: { active },
  });
}

async function activeTagIds(s: ScopedSession, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await s.tx
    .select({ id: candidateTags.id })
    .from(candidateTags)
    .where(
      and(
        eq(candidateTags.orgId, s.actor.orgId),
        inArray(candidateTags.id, ids),
        eq(candidateTags.active, true),
      ),
    );
  if (rows.length !== new Set(ids).size) throw new ValidationError('errors.pipeline.unknownTag');
  return rows.map((r) => r.id);
}

/** Sets the full tag list of one candidate. */
export async function setCandidateTags(s: ScopedSession, candidateId: string, tagIds: string[]) {
  const { row } = await loadCandidate(s, candidateId, p['recruitment.candidate.manage']);
  const wanted = await activeTagIds(s, tagIds);
  const have = (await tagsOf(s, [row.id])).get(row.id) ?? [];
  const add = wanted.filter((id) => !have.some((t) => t.id === id));
  const remove = have.filter((t) => !wanted.includes(t.id)).map((t) => t.id);
  if (add.length)
    await s.tx.insert(candidateTagLinks).values(
      add.map((tagId) => ({
        orgId: s.actor.orgId,
        candidateId: row.id,
        tagId,
        addedBy: s.actor.userId,
      })),
    );
  if (remove.length)
    await s.tx
      .delete(candidateTagLinks)
      .where(
        and(eq(candidateTagLinks.candidateId, row.id), inArray(candidateTagLinks.tagId, remove)),
      );
  if (add.length || remove.length) {
    await s.audit({
      action: 'recruitment.candidate.tags',
      entityType: 'recruitment.candidate',
      entityId: row.id,
      before: { tags: have.map((t) => t.name) },
      after: { added: add.length, removed: remove.length },
    });
  }
}

/** Adds or removes tags on the candidates behind many applications. */
export async function bulkTag(
  s: ScopedSession,
  input: {
    applicationIds: string[];
    add?: string[] | undefined;
    remove?: string[] | undefined;
  },
) {
  const orgId = s.actor.orgId;
  const scope = await s.where(applicationsCandidateResource, p['recruitment.candidate.manage']);
  const add = await activeTagIds(s, input.add ?? []);
  const rows = await s.tx
    .selectDistinct({ candidateId: applicationPipeline.candidateId })
    .from(applicationPipeline)
    .innerJoin(applications, eq(applications.id, applicationPipeline.applicationId))
    .where(and(scope, inArray(applications.id, input.applicationIds)));
  const ids = rows.map((r) => r.candidateId);
  if (ids.length === 0) throw new NotFoundError();
  for (const candidateId of ids) {
    for (const tagId of add) {
      await s.tx
        .insert(candidateTagLinks)
        .values({ orgId, candidateId, tagId, addedBy: s.actor.userId })
        .onConflictDoNothing();
    }
  }
  if (input.remove?.length) {
    await s.tx
      .delete(candidateTagLinks)
      .where(
        and(
          inArray(candidateTagLinks.candidateId, ids),
          inArray(candidateTagLinks.tagId, input.remove),
        ),
      );
  }
  await s.audit({
    action: 'recruitment.candidate.bulk_tag',
    entityType: 'recruitment.candidate',
    entityId: ids[0]!,
    after: { candidates: ids.length, added: add.length, removed: input.remove?.length ?? 0 },
  });
  return { candidates: ids.length };
}

// ── duplicates and merges ────────────────────────────────────────────────────────────────────────

export async function listDuplicates(s: ScopedSession) {
  if (!hasPermission(s.actor, p['recruitment.application.read'])) throw new NotFoundError();
  const open = await s.tx
    .select()
    .from(candidateDuplicates)
    .where(
      and(eq(candidateDuplicates.orgId, s.actor.orgId), eq(candidateDuplicates.status, 'open')),
    )
    .orderBy(desc(candidateDuplicates.score))
    .limit(100);
  const visible = await s.tx
    .select()
    .from(candidates)
    .where(
      and(
        eq(candidates.orgId, s.actor.orgId),
        inArray(
          candidates.id,
          [...new Set(open.flatMap((d) => [d.candidateAId, d.candidateBId]))].length
            ? [...new Set(open.flatMap((d) => [d.candidateAId, d.candidateBId]))]
            : ['00000000-0000-0000-0000-000000000000'],
        ),
        await candidatesInScope(s, p['recruitment.application.read']),
      ),
    );
  const byId = new Map(visible.map((c) => [c.id, c]));
  const apps = await applicationsOf(
    s,
    visible.map((c) => c.id),
  );
  return open.flatMap((d) => {
    const a = byId.get(d.candidateAId);
    const b = byId.get(d.candidateBId);
    if (!a || !b) return [];
    return [
      {
        id: d.id,
        reason: d.reason,
        score: d.score,
        a: toListItem(s, a, { applications: apps.get(a.id) ?? [], tags: [], duplicated: true }),
        b: toListItem(s, b, { applications: apps.get(b.id) ?? [], tags: [], duplicated: true }),
      },
    ];
  });
}

export async function dismissDuplicate(s: ScopedSession, id: string) {
  if (!hasPermission(s.actor, p['recruitment.candidate.manage'])) throw new NotFoundError();
  const [pair] = await s.tx
    .select()
    .from(candidateDuplicates)
    .where(
      and(
        eq(candidateDuplicates.orgId, s.actor.orgId),
        eq(candidateDuplicates.id, id),
        eq(candidateDuplicates.status, 'open'),
      ),
    )
    .for('update');
  if (!pair) throw new NotFoundError();
  await loadCandidate(s, pair.candidateAId, p['recruitment.candidate.manage']);
  await loadCandidate(s, pair.candidateBId, p['recruitment.candidate.manage']);
  await s.tx
    .update(candidateDuplicates)
    .set({ status: 'dismissed', decidedBy: s.actor.userId, decidedAt: sql`now()` })
    .where(eq(candidateDuplicates.id, id));
  await s.audit({
    action: 'recruitment.candidate.duplicate_dismiss',
    entityType: 'recruitment.candidate',
    entityId: pair.candidateAId,
    after: { other: pair.candidateBId, reason: pair.reason },
  });
}

/**
 * Folds one candidate into another. Nothing is deleted: the folded candidate stays as a row marked
 * `merged`, its applications move to the survivor, and the merge is recorded and audited. Both
 * candidates must be in the viewer's scope.
 */
export async function mergeCandidates(
  s: ScopedSession,
  input: { intoId: string; fromId: string },
): Promise<{ intoId: string; moved: number }> {
  const orgId = s.actor.orgId;
  const manage = p['recruitment.candidate.manage'];
  await s.where(applicationsCandidateResource, manage); // denied as a whole without the permission
  if (input.intoId === input.fromId) throw new ValidationError('errors.pipeline.mergeSame');
  const into = (await loadCandidate(s, input.intoId, manage)).row;
  const from = (await loadCandidate(s, input.fromId, manage)).row;
  if (into.id === from.id) throw new ValidationError('errors.pipeline.mergeSame');
  // Lock both rows in a fixed order so two merges cannot deadlock.
  const [first, second] = orderedPair(into.id, from.id);
  const locked = await s.tx
    .select()
    .from(candidates)
    .where(and(eq(candidates.orgId, orgId), inArray(candidates.id, [first, second])))
    .orderBy(candidates.id)
    .for('update');
  if (locked.some((c) => c.status !== 'active'))
    throw new ConflictError('errors.pipeline.mergeDone');

  const moved = await s.tx
    .update(applicationPipeline)
    .set({ candidateId: into.id })
    .where(and(eq(applicationPipeline.orgId, orgId), eq(applicationPipeline.candidateId, from.id)))
    .returning({ id: applicationPipeline.applicationId });
  // Tags follow; notes, messages and the timeline are read across the whole family.
  const tagRows = await s.tx
    .select()
    .from(candidateTagLinks)
    .where(eq(candidateTagLinks.candidateId, from.id));
  for (const t of tagRows) {
    await s.tx
      .insert(candidateTagLinks)
      .values({ orgId, candidateId: into.id, tagId: t.tagId, addedBy: t.addedBy })
      .onConflictDoNothing();
  }
  // Empty fields of the survivor are filled from the folded candidate; nothing is overwritten.
  const fill: Partial<typeof candidates.$inferInsert> = {};
  if (!into.phone && from.phone)
    Object.assign(fill, { phone: from.phone, phoneKey: from.phoneKey });
  if (!into.email && from.email)
    Object.assign(fill, { email: from.email, emailKey: from.emailKey });
  if (!into.userId && from.userId) fill.userId = from.userId;
  if (!into.location && from.location) fill.location = from.location;
  if (into.totalExperienceYears === null && from.totalExperienceYears !== null)
    fill.totalExperienceYears = from.totalExperienceYears;
  if (into.solarExperience === null && from.solarExperience !== null) {
    fill.solarExperience = from.solarExperience;
    fill.solarExperienceYears = from.solarExperienceYears;
  }
  const skills = [...new Set([...into.skills, ...from.skills])];
  await s.tx
    .update(candidates)
    .set({
      ...fill,
      skills,
      profile: { ...from.profile, ...into.profile },
      lastActivityAt: sql`now()`,
      updatedBy: s.actor.userId,
    })
    .where(eq(candidates.id, into.id));
  await s.tx
    .update(candidates)
    .set({ status: 'merged', mergedIntoId: into.id, updatedBy: s.actor.userId })
    .where(eq(candidates.id, from.id));
  await s.tx.insert(candidateMerges).values({
    orgId,
    fromCandidateId: from.id,
    intoCandidateId: into.id,
    applicationIds: moved.map((m) => m.id),
    mergedBy: s.actor.userId!,
    createdAt: new Date(),
  });
  // Every open suggestion that involves either one is settled.
  await s.tx
    .update(candidateDuplicates)
    .set({ status: 'merged', decidedBy: s.actor.userId, decidedAt: sql`now()` })
    .where(
      and(
        eq(candidateDuplicates.orgId, orgId),
        eq(candidateDuplicates.status, 'open'),
        or(
          inArray(candidateDuplicates.candidateAId, [from.id]),
          inArray(candidateDuplicates.candidateBId, [from.id]),
        ),
      ),
    );
  await s.audit({
    action: 'recruitment.candidate.merge',
    entityType: 'recruitment.candidate',
    entityId: into.id,
    before: { from: from.id },
    after: { into: into.id, applications: moved.length },
  });
  return { intoId: into.id, moved: moved.length };
}

// ── manual profile entry and consent ─────────────────────────────────────────────────────────────

const profilePatchSchema = z
  .object({
    education: z.unknown().optional(),
    experience: z.unknown().optional(),
    totalYears: z.unknown().optional(),
    solarExperience: z.unknown().optional(),
    skills: z.unknown().optional(),
    certifications: z.unknown().optional(),
    location: z.unknown().optional(),
  })
  .strict();

/** HR types profile values by hand (when extraction is off or wrong). Audited like a confirmation. */
export async function updateCandidateProfile(
  s: ScopedSession,
  candidateId: string,
  raw: z.input<typeof profilePatchSchema>,
) {
  const { row } = await loadCandidate(s, candidateId, p['recruitment.candidate.manage']);
  const patch = profilePatchSchema.parse(raw);
  const fields: ProfileFields = {};
  for (const key of Object.keys(patch) as ExtractionFieldKey[]) {
    const value = patch[key];
    if (value === undefined) continue;
    if (!(key in fieldValueSchemas)) throw new ValidationError('errors.pipeline.badProfile');
    const parsed = parseFieldValue(key, value);
    if (!parsed.ok) throw new ValidationError('errors.pipeline.badProfile');
    (fields as Record<string, unknown>)[key] = parsed.value;
  }
  if (Object.keys(fields).length === 0) return;
  const before = profileView(row);
  await applyProfileFields(s.tx, row, fields);
  await s.audit({
    action: 'recruitment.candidate.profile_update',
    entityType: 'recruitment.candidate',
    entityId: row.id,
    before: { fields: Object.keys(fields), updatedAt: before.updatedAt },
    after: { fields: Object.keys(fields), source: 'manual' },
  });
}

/** Records that the candidate withdrew consent: they leave the talent pool and get no more messages. */
export async function withdrawConsent(s: ScopedSession, candidateId: string, note?: string) {
  const { row } = await loadCandidate(s, candidateId, p['recruitment.candidate.manage']);
  if (row.consentWithdrawnAt) return;
  await s.tx
    .update(candidates)
    .set({ consentWithdrawnAt: new Date(), consentWithdrawnBy: s.actor.userId })
    .where(eq(candidates.id, row.id));
  await s.audit({
    action: 'recruitment.candidate.consent_withdrawn',
    entityType: 'recruitment.candidate',
    entityId: row.id,
    after: { note: note?.slice(0, 300) ?? null },
  });
}

export interface CandidateMatch {
  id: string;
  fullName: string;
  /** The latest application the viewer may see: its opening and the stage it is at. */
  openingTitle: string | null;
  stageName: string | null;
}

/**
 * Global search (UI-07): candidates the viewer may see (the same rule as `listCandidates`) whose
 * name holds every word, most recently active first. Never matched on phone or e-mail. The context
 * line comes only from applications inside the viewer's scope. One statement; unlike the list it
 * writes nothing (no back-filling of old board positions). `words` are lower case.
 */
export async function findCandidates(
  s: ScopedSession,
  words: readonly string[],
  limit: number,
): Promise<CandidateMatch[]> {
  const read = p['recruitment.application.read'];
  if (words.length === 0 || !hasPermission(s.actor, read)) return [];
  const scope = await s.where(applicationsResource, read);
  const latest = sql`(select json_build_object('opening', ${jobOpenings.publicTitle}, 'stage', ${openingStages.name})
      from ${applicationPipeline}
      join ${applications} on ${applications.id} = ${applicationPipeline.applicationId}
      join ${jobOpenings} on ${jobOpenings.id} = ${applicationPipeline.openingId}
      join ${openingStages} on ${openingStages.id} = ${applicationPipeline.stageId}
     where ${applicationPipeline.candidateId} = ${candidates.id} and ${scope}
     order by ${applications.submittedAt} desc limit 1)`;
  const rows = await s.tx
    .select({
      id: candidates.id,
      fullName: candidates.fullName,
      latest: sql<{ opening: string; stage: string } | null>`${latest}`,
    })
    .from(candidates)
    .where(
      and(
        eq(candidates.orgId, s.actor.orgId),
        eq(candidates.status, 'active'),
        await candidatesInScope(s, read),
        ...words.map((word) => sql`strpos(lower(${candidates.fullName}), ${word}) > 0`),
      ),
    )
    .orderBy(desc(candidates.lastActivityAt), asc(candidates.fullName))
    .limit(limit);
  return rows.map((row) => ({
    id: row.id,
    fullName: row.fullName,
    openingTitle: row.latest?.opening ?? null,
    stageName: row.latest?.stage ?? null,
  }));
}
