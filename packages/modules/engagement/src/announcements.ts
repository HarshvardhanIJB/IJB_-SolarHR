import { and, desc, eq } from '@solarhr/db/orm';
import {
  engagementAnnouncementReads,
  engagementAnnouncements,
  type AnnouncementRow,
} from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { z } from 'zod';
import { audienceInput, peopleIn } from './audience';
import { now } from './clock';
import {
  followable,
  me,
  meOrNull,
  orgDays,
  orgToday,
  peopleOn,
  personNames,
  placeNames,
  requireOrgWide,
  requirePermission,
  type Person,
} from './context';
import { LINKS, engagementEvents, tell } from './events';
import { inAudience } from './pure/audience';

/*
 * Announcements: to an audience, between two dates, optionally to be acknowledged. Somebody outside
 * the audience is told "not found" by every read, and is never sent the notice.
 */

export const AUDIT_ANNOUNCEMENT = 'engagement.announcement';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const announcementInput = z.strictObject({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(5000),
  audience: audienceInput,
  publishOn: day,
  expiresOn: day.nullish(),
  pinned: z.boolean().default(false),
  mustAcknowledge: z.boolean().default(false),
  ackDueOn: day.nullish(),
});
export type AnnouncementInput = z.input<typeof announcementInput>;

function parse(raw: AnnouncementInput) {
  const parsed = announcementInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.engagement.announcement');
  const input = parsed.data;
  if (input.expiresOn && input.expiresOn < input.publishOn) {
    throw new ValidationError('errors.engagement.announcementDates');
  }
  return {
    ...input,
    expiresOn: input.expiresOn ?? null,
    ackDueOn: input.mustAcknowledge ? (input.ackDueOn ?? null) : null,
  };
}

async function byId(s: ScopedSession, id: string, lock = false): Promise<AnnouncementRow> {
  const query = s.tx
    .select()
    .from(engagementAnnouncements)
    .where(
      and(eq(engagementAnnouncements.orgId, s.actor.orgId), eq(engagementAnnouncements.id, id)),
    );
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw new NotFoundError();
  return row;
}

export const isLive = (a: AnnouncementRow, today: string) =>
  a.status === 'published' &&
  a.publishOn <= today &&
  (a.expiresOn === null || a.expiresOn >= today);

export async function createAnnouncement(
  s: ScopedSession,
  raw: AnnouncementInput,
): Promise<{ id: string }> {
  requireOrgWide(s.actor, 'engagement.announcement.manage');
  const input = parse(raw);
  const [row] = await s.tx
    .insert(engagementAnnouncements)
    .values({
      ...input,
      orgId: s.actor.orgId,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: engagementAnnouncements.id });
  await s.audit({
    action: 'engagement.announcement.create',
    entityType: AUDIT_ANNOUNCEMENT,
    entityId: row!.id,
    metadata: { title: input.title },
  });
  return row!;
}

export async function updateAnnouncement(
  s: ScopedSession,
  id: string,
  raw: AnnouncementInput,
): Promise<{ id: string }> {
  requireOrgWide(s.actor, 'engagement.announcement.manage');
  const input = parse(raw);
  const row = await byId(s, id, true);
  if (row.status !== 'draft') throw new ConflictError('errors.engagement.announcementPublished');
  await s.tx
    .update(engagementAnnouncements)
    .set({ ...input, updatedBy: s.actor.userId })
    .where(eq(engagementAnnouncements.id, id));
  return { id };
}

/** Tells the audience, once. */
export async function announce(
  s: ScopedSession,
  row: AnnouncementRow,
  everyone: Map<string, Person>,
  today: string,
): Promise<void> {
  await s.tx
    .update(engagementAnnouncements)
    .set({ announcedOn: today })
    .where(eq(engagementAnnouncements.id, row.id));
  await tell(
    s,
    engagementEvents.announcement,
    peopleIn(everyone, row.audience).map((p) => p.userId),
    { announcement: row.title },
    LINKS.announcement(row.id),
  );
}

export async function publishAnnouncement(s: ScopedSession, id: string): Promise<void> {
  requireOrgWide(s.actor, 'engagement.announcement.manage');
  const row = await byId(s, id, true);
  if (row.status !== 'draft') throw new ConflictError('errors.engagement.announcementPublished');
  const today = await orgToday(s);
  if (row.expiresOn && row.expiresOn < today) {
    throw new ValidationError('errors.engagement.announcementDates');
  }
  const everyone = await peopleOn(s, today);
  if (peopleIn(everyone, row.audience).length === 0) {
    throw new ValidationError('errors.engagement.audienceTooSmall');
  }
  // Today at the earliest: a date gone by would claim it had been there to read.
  const publishOn = row.publishOn < today ? today : row.publishOn;
  const [published] = await s.tx
    .update(engagementAnnouncements)
    .set({ status: 'published', publishOn, updatedBy: s.actor.userId })
    .where(eq(engagementAnnouncements.id, id))
    .returning();
  await s.audit({
    action: 'engagement.announcement.publish',
    entityType: AUDIT_ANNOUNCEMENT,
    entityId: id,
    before: { status: 'draft' },
    after: { status: 'published', publishOn },
  });
  if (publishOn <= today) await announce(s, published!, everyone, today);
}

export async function withdrawAnnouncement(s: ScopedSession, id: string): Promise<void> {
  requireOrgWide(s.actor, 'engagement.announcement.manage');
  const row = await byId(s, id, true);
  if (row.status !== 'published') throw new ConflictError('errors.engagement.notPublished');
  await s.tx
    .update(engagementAnnouncements)
    .set({ status: 'withdrawn', updatedBy: s.actor.userId })
    .where(eq(engagementAnnouncements.id, id));
  await s.audit({
    action: 'engagement.announcement.withdraw',
    entityType: AUDIT_ANNOUNCEMENT,
    entityId: id,
    before: { status: 'published' },
    after: { status: 'withdrawn' },
  });
}

export async function setPinned(s: ScopedSession, id: string, pinned: boolean): Promise<void> {
  requireOrgWide(s.actor, 'engagement.announcement.manage');
  await byId(s, id, true);
  await s.tx
    .update(engagementAnnouncements)
    .set({ pinned, updatedBy: s.actor.userId })
    .where(eq(engagementAnnouncements.id, id));
  await s.audit({
    action: 'engagement.announcement.pin',
    entityType: AUDIT_ANNOUNCEMENT,
    entityId: id,
    after: { pinned },
  });
}

export interface MyAnnouncement {
  id: string;
  title: string;
  publishOn: string;
  pinned: boolean;
  mustAcknowledge: boolean;
  ackDueOn: string | null;
  read: boolean;
  acknowledgedOn: string | null;
}

async function myReads(s: ScopedSession, personId: string) {
  const rows = await s.tx
    .select()
    .from(engagementAnnouncementReads)
    .where(eq(engagementAnnouncementReads.personId, personId));
  return new Map(rows.map((r) => [r.announcementId, r]));
}

/** What is for me and live today: pinned first, then newest. */
export async function myAnnouncements(s: ScopedSession): Promise<MyAnnouncement[]> {
  requirePermission(s.actor, 'engagement.announcement.read');
  const today = await orgToday(s);
  const own = await meOrNull(s, await peopleOn(s, today));
  if (!own) return [];
  const rows = await s.tx
    .select()
    .from(engagementAnnouncements)
    .where(
      and(
        eq(engagementAnnouncements.orgId, s.actor.orgId),
        eq(engagementAnnouncements.status, 'published'),
      ),
    )
    .orderBy(
      desc(engagementAnnouncements.pinned),
      desc(engagementAnnouncements.publishOn),
      desc(engagementAnnouncements.createdAt),
    );
  const reads = await myReads(s, own.personId);
  const dayOf = await orgDays(s);
  const out: MyAnnouncement[] = [];
  for (const a of rows) {
    if (!isLive(a, today) || !inAudience(a.audience, own)) continue;
    const read = reads.get(a.id);
    out.push({
      id: a.id,
      title: a.title,
      publishOn: a.publishOn,
      pinned: a.pinned,
      mustAcknowledge: a.mustAcknowledge,
      ackDueOn: a.ackDueOn,
      read: Boolean(read),
      acknowledgedOn: read?.acknowledgedAt ? dayOf(read.acknowledgedAt) : null,
    });
  }
  return out;
}

/** The announcement, only for somebody it is for. Anything else is "not found". */
async function mine(s: ScopedSession, id: string, lock = false) {
  requirePermission(s.actor, 'engagement.announcement.read');
  const today = await orgToday(s);
  const own = await me(s, await peopleOn(s, today));
  const row = await byId(s, id, lock);
  if (!isLive(row, today) || !inAudience(row.audience, own)) throw new NotFoundError();
  return { row, own };
}

export interface AnnouncementDetail extends MyAnnouncement {
  body: string;
}

/** Opens an announcement and records that it was read. */
export async function openAnnouncement(s: ScopedSession, id: string): Promise<AnnouncementDetail> {
  const { row, own } = await mine(s, id);
  await s.tx
    .insert(engagementAnnouncementReads)
    .values({ orgId: s.actor.orgId, announcementId: id, personId: own.personId, readAt: now() })
    .onConflictDoNothing();
  const read = (await myReads(s, own.personId)).get(id);
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    publishOn: row.publishOn,
    pinned: row.pinned,
    mustAcknowledge: row.mustAcknowledge,
    ackDueOn: row.ackDueOn,
    read: true,
    acknowledgedOn: read?.acknowledgedAt ? await orgToday(s, read.acknowledgedAt) : null,
  };
}

export async function acknowledgeAnnouncement(s: ScopedSession, id: string): Promise<void> {
  const { row, own } = await mine(s, id, true);
  if (!row.mustAcknowledge) throw new ConflictError('errors.engagement.noAcknowledgement');
  const at = now();
  await s.tx
    .insert(engagementAnnouncementReads)
    .values({ orgId: s.actor.orgId, announcementId: id, personId: own.personId, readAt: at })
    .onConflictDoNothing();
  const read = (await myReads(s, own.personId)).get(id);
  if (read?.acknowledgedAt) return;
  await s.tx
    .update(engagementAnnouncementReads)
    .set({ acknowledgedAt: at })
    .where(
      and(
        eq(engagementAnnouncementReads.announcementId, id),
        eq(engagementAnnouncementReads.personId, own.personId),
      ),
    );
  await s.audit({
    action: 'engagement.announcement.acknowledge',
    entityType: AUDIT_ANNOUNCEMENT,
    entityId: id,
    metadata: { personId: own.personId },
  });
}

export interface AnnouncementListItem {
  id: string;
  title: string;
  status: string;
  publishOn: string;
  expiresOn: string | null;
  pinned: boolean;
  mustAcknowledge: boolean;
  audience: number;
  read: number;
  acknowledged: number;
}

/**
 * HR: every announcement with its counts. A manager (team scope): those that reach somebody of their
 * line, counted over their line only.
 */
export async function listAnnouncements(s: ScopedSession): Promise<AnnouncementListItem[]> {
  const line = await followable(s, 'engagement.announcement.track');
  const today = await orgToday(s);
  const everyone = await peopleOn(s, today);
  const rows = await s.tx
    .select()
    .from(engagementAnnouncements)
    .where(eq(engagementAnnouncements.orgId, s.actor.orgId))
    .orderBy(desc(engagementAnnouncements.publishOn), desc(engagementAnnouncements.createdAt));
  const reads = await s.tx
    .select()
    .from(engagementAnnouncementReads)
    .where(eq(engagementAnnouncementReads.orgId, s.actor.orgId));
  const out: AnnouncementListItem[] = [];
  for (const a of rows) {
    if (line && (a.status !== 'published' || a.publishOn > today)) continue;
    const audience = peopleIn(everyone, a.audience).filter((p) => !line || line.has(p.personId));
    if (line && audience.length === 0) continue;
    const ofThis = reads.filter(
      (r) => r.announcementId === a.id && (!line || line.has(r.personId)),
    );
    out.push({
      id: a.id,
      title: a.title,
      status: a.status,
      publishOn: a.publishOn,
      expiresOn: a.expiresOn,
      pinned: a.pinned,
      mustAcknowledge: a.mustAcknowledge,
      audience: audience.length,
      read: ofThis.length,
      acknowledged: ofThis.filter((r) => r.acknowledgedAt).length,
    });
  }
  return out;
}

/** The draft or published announcement as its author sees it. */
export async function getAnnouncement(s: ScopedSession, id: string): Promise<AnnouncementRow> {
  requireOrgWide(s.actor, 'engagement.announcement.manage');
  return byId(s, id);
}

export interface ReportRow {
  personId: string;
  name: string;
  department: string;
  readOn: string | null;
  acknowledgedOn: string | null;
}

/** Who has read and acknowledged; for a manager, their own line only. */
export async function announcementReport(
  s: ScopedSession,
  id: string,
): Promise<{ title: string; mustAcknowledge: boolean; rows: ReportRow[] }> {
  const line = await followable(s, 'engagement.announcement.track');
  const today = await orgToday(s);
  const row = await byId(s, id);
  const everyone = await peopleOn(s, today);
  const names = await personNames(s);
  const departments = new Map(
    (await placeNames(s)).departments.map((d) => [d.id, d.name] as const),
  );
  const reads = await s.tx
    .select()
    .from(engagementAnnouncementReads)
    .where(eq(engagementAnnouncementReads.announcementId, id));
  const readOf = new Map(reads.map((r) => [r.personId, r]));
  // Those it reaches today, and anybody who read it and has moved since.
  const ids = new Set([
    ...peopleIn(everyone, row.audience).map((p) => p.personId),
    ...reads.map((r) => r.personId),
  ]);
  const visible = [...ids].filter((p) => !line || line.has(p));
  const notOut = row.status !== 'published' || row.publishOn > today;
  if (line && (visible.length === 0 || notOut)) throw new NotFoundError();
  const dayOf = await orgDays(s);
  const rows: ReportRow[] = [];
  for (const personId of visible) {
    const read = readOf.get(personId);
    const seat = everyone.get(personId);
    rows.push({
      personId,
      name: names.get(personId) ?? '',
      department: seat ? (departments.get(seat.departmentId) ?? '') : '',
      readOn: read ? dayOf(read.readAt) : null,
      acknowledgedOn: read?.acknowledgedAt ? dayOf(read.acknowledgedAt) : null,
    });
  }
  rows.sort(
    (a, b) =>
      Number(Boolean(a.acknowledgedOn)) - Number(Boolean(b.acknowledgedOn)) ||
      a.name.localeCompare(b.name),
  );
  return { title: row.title, mustAcknowledge: row.mustAcknowledge, rows };
}
