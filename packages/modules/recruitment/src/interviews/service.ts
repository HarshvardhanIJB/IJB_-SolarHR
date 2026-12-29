import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, sql } from '@solarhr/db/orm';
import {
  applicationPipeline,
  applications,
  candidateMessages,
  interviewEvents as interviewEventRows,
  interviewPanel,
  interviewRounds,
  interviews,
  interviewScorecards,
  jobOpenings,
  notificationDeliveries,
  notificationDeliveryExtras,
  openingStages,
  orgs,
  users,
  INTERVIEW_MODES,
  type Database,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  getFieldCipher,
  hasPermission,
  NotFoundError,
  ScopedSession,
  systemActor,
  ValidationError,
  withScope,
  type Actor,
} from '@solarhr/core';
import { moveApplication } from '../pipeline/service';
import { recruitmentPermissions as p } from '../permissions';
import { applicationsResource, interviewsResource, openingsResource } from '../resources';
import { addDaysISO, sessionToday } from '../util';
import { resolveScorecardTemplate } from '../scorecards/templates';
import { findConflicts, type BusyEntry } from './conflicts';
import { interviewEvents } from './events';
import { buildInvite } from './ics';
import {
  type ApplicationContext,
  INTERVIEW_MESSAGE_KEYS,
  loadApplicationFor,
  loadApplicationUnscoped,
  messageCandidateWithReason,
  notifyQuietly,
  portalLink,
  requireStaff,
  trustedSession,
  userNames,
  usersWithPermission,
  type CandidateMessage,
  type CandidateNotice,
} from './shared';
import { allowedActions, nextStatus, type InterviewAction, type InterviewStatus } from './state';
import { addMinutes, DATE_RE, describeInstant, TIME_RE, utcToZoned, zonedToUtc } from './time';

/*
 * REC-08 Interviews: rounds as data, scheduling with a panel, conflict warnings, calendar invites,
 * the candidate's confirmation, and reschedule, cancel and no-show as audited status changes.
 * Scheduling moves the card to the interview stage through WP-14's moveApplication.
 */

type InterviewRow = typeof interviews.$inferSelect;
export type InterviewMode = (typeof INTERVIEW_MODES)[number];

const MODE_TEXT: Record<InterviewMode, string> = {
  in_person: 'In person',
  video: 'Video call',
  phone: 'Phone call',
};

export const interviewPath = (id: string) => `/staff/hiring/my-interviews/${id}`;

async function orgZone(ex: Executor, orgId: string): Promise<string> {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return org?.timezone ?? 'Asia/Kolkata';
}

// ── rounds ───────────────────────────────────────────────────────────────────────────────────────

export interface RoundView {
  id: string;
  openingId: string | null;
  name: string;
  position: number;
  durationMinutes: number;
  mode: InterviewMode;
  scorecardTemplateId: string | null;
  active: boolean;
}

const toRound = (r: typeof interviewRounds.$inferSelect): RoundView => ({
  id: r.id,
  openingId: r.openingId,
  name: r.name,
  position: r.position,
  durationMinutes: r.durationMinutes,
  mode: r.mode as InterviewMode,
  scorecardTemplateId: r.scorecardTemplateId,
  active: r.active,
});

/** An opening's own rounds; the first call copies the organisation's default rounds. */
export async function ensureOpeningRounds(
  ex: Executor,
  orgId: string,
  openingId: string,
): Promise<(typeof interviewRounds.$inferSelect)[]> {
  const load = () =>
    ex
      .select()
      .from(interviewRounds)
      .where(and(eq(interviewRounds.orgId, orgId), eq(interviewRounds.openingId, openingId)))
      .orderBy(asc(interviewRounds.position));
  const own = await load();
  if (own.length > 0) return own;
  const defaults = await ex
    .select()
    .from(interviewRounds)
    .where(
      and(
        eq(interviewRounds.orgId, orgId),
        isNull(interviewRounds.openingId),
        eq(interviewRounds.active, true),
      ),
    )
    .orderBy(asc(interviewRounds.position));
  if (defaults.length === 0) return [];
  await ex
    .insert(interviewRounds)
    .values(
      defaults.map((d, index) => ({
        orgId,
        openingId,
        name: d.name,
        position: index,
        durationMinutes: d.durationMinutes,
        mode: d.mode,
        scorecardTemplateId: d.scorecardTemplateId,
      })),
    )
    .onConflictDoNothing();
  return load();
}

/** Rounds of one opening, or the organisation defaults when no opening is given. */
export async function listRounds(
  s: ScopedSession,
  openingId: string | null,
  options: { all?: boolean } = {},
): Promise<RoundView[]> {
  const settings = hasPermission(s.actor, p['recruitment.interview.settings']);
  if (!settings && !hasPermission(s.actor, p['recruitment.interview.read']))
    throw new NotFoundError();
  const orgId = s.actor.orgId;
  if (openingId) {
    // The opening must be visible to the viewer.
    await s.get(openingsResource, openingId);
    const rows = await ensureOpeningRounds(s.tx, orgId, openingId);
    return rows.filter((r) => options.all || r.active).map(toRound);
  }
  const rows = await s.tx
    .select()
    .from(interviewRounds)
    .where(and(eq(interviewRounds.orgId, orgId), isNull(interviewRounds.openingId)))
    .orderBy(asc(interviewRounds.position));
  return rows.filter((r) => options.all || r.active).map(toRound);
}

export const roundSchema = z.object({
  openingId: z.uuid().nullish(),
  name: z.string().trim().min(2).max(80),
  durationMinutes: z.number().int().min(10).max(480),
  mode: z.enum(INTERVIEW_MODES),
  scorecardTemplateId: z.uuid().nullish(),
});
export type RoundInput = z.input<typeof roundSchema>;

function requireSettings(s: ScopedSession) {
  if (!hasPermission(s.actor, p['recruitment.interview.settings'])) throw new NotFoundError();
}

export async function saveRound(
  s: ScopedSession,
  id: string | null,
  raw: RoundInput,
): Promise<{ id: string }> {
  requireSettings(s);
  const input = roundSchema.parse(raw);
  const orgId = s.actor.orgId;
  const scopeOpening = input.openingId
    ? eq(interviewRounds.openingId, input.openingId)
    : isNull(interviewRounds.openingId);
  const values = {
    name: input.name,
    durationMinutes: input.durationMinutes,
    mode: input.mode,
    scorecardTemplateId: input.scorecardTemplateId ?? null,
    updatedBy: s.actor.userId,
  };
  if (input.openingId) await ensureOpeningRounds(s.tx, orgId, input.openingId);
  const [clash] = await s.tx
    .select({ id: interviewRounds.id })
    .from(interviewRounds)
    .where(
      and(
        eq(interviewRounds.orgId, orgId),
        scopeOpening,
        sql`lower(${interviewRounds.name}) = lower(${input.name})`,
        id ? ne(interviewRounds.id, id) : undefined,
      ),
    );
  if (clash) throw new ConflictError('errors.interviews.round.duplicate');
  if (id) {
    const [row] = await s.tx
      .update(interviewRounds)
      .set(values)
      .where(and(eq(interviewRounds.orgId, orgId), eq(interviewRounds.id, id)))
      .returning({ id: interviewRounds.id });
    if (!row) throw new NotFoundError();
    await s.audit({
      action: 'recruitment.interview_round.update',
      entityType: 'recruitment.interview_round',
      entityId: id,
      after: { name: input.name, durationMinutes: input.durationMinutes, mode: input.mode },
    });
    return { id };
  }
  const [last] = await s.tx
    .select({ position: interviewRounds.position })
    .from(interviewRounds)
    .where(and(eq(interviewRounds.orgId, orgId), scopeOpening))
    .orderBy(desc(interviewRounds.position))
    .limit(1);
  const [row] = await s.tx
    .insert(interviewRounds)
    .values({
      orgId,
      openingId: input.openingId ?? null,
      ...values,
      position: (last?.position ?? -1) + 1,
      createdBy: s.actor.userId,
    })
    .returning({ id: interviewRounds.id });
  await s.audit({
    action: 'recruitment.interview_round.create',
    entityType: 'recruitment.interview_round',
    entityId: row!.id,
    after: { name: input.name, durationMinutes: input.durationMinutes, mode: input.mode },
  });
  return { id: row!.id };
}

export async function setRoundActive(s: ScopedSession, id: string, active: boolean) {
  requireSettings(s);
  const [row] = await s.tx
    .update(interviewRounds)
    .set({ active, updatedBy: s.actor.userId })
    .where(and(eq(interviewRounds.orgId, s.actor.orgId), eq(interviewRounds.id, id)))
    .returning({ id: interviewRounds.id });
  if (!row) throw new NotFoundError();
  await s.audit({
    action: 'recruitment.interview_round.set_active',
    entityType: 'recruitment.interview_round',
    entityId: id,
    after: { active },
  });
}

/** Moves a round one place earlier or later within its set. */
export async function moveRound(s: ScopedSession, id: string, direction: 'up' | 'down') {
  requireSettings(s);
  const orgId = s.actor.orgId;
  const [round] = await s.tx
    .select()
    .from(interviewRounds)
    .where(and(eq(interviewRounds.orgId, orgId), eq(interviewRounds.id, id)));
  if (!round) throw new NotFoundError();
  const siblings = await s.tx
    .select()
    .from(interviewRounds)
    .where(
      and(
        eq(interviewRounds.orgId, orgId),
        round.openingId
          ? eq(interviewRounds.openingId, round.openingId)
          : isNull(interviewRounds.openingId),
      ),
    )
    .orderBy(asc(interviewRounds.position));
  const index = siblings.findIndex((r) => r.id === id);
  const swap = siblings[direction === 'up' ? index - 1 : index + 1];
  if (!swap) return;
  await s.tx
    .update(interviewRounds)
    .set({ position: swap.position })
    .where(eq(interviewRounds.id, round.id));
  await s.tx
    .update(interviewRounds)
    .set({ position: round.position })
    .where(eq(interviewRounds.id, swap.id));
}

// ── panel ────────────────────────────────────────────────────────────────────────────────────────

export interface PanelOption {
  id: string;
  name: string;
}

/** Staff who may sit on a panel (they hold the participate permission). */
export async function listPanelOptions(s: ScopedSession): Promise<PanelOption[]> {
  if (!hasPermission(s.actor, p['recruitment.interview.manage'])) throw new NotFoundError();
  const today = await sessionToday(s);
  const rows = await usersWithPermission(
    s.tx,
    s.actor.orgId,
    p['recruitment.interview.participate'],
    today,
  );
  return rows.map((r) => ({ id: r.id, name: r.name }));
}

const panelSchema = z
  .array(z.object({ userId: z.uuid(), isLead: z.boolean().optional() }))
  .min(1)
  .max(8)
  .refine((list) => new Set(list.map((m) => m.userId)).size === list.length, {
    message: 'duplicate',
  });

async function assertPanelEligible(s: ScopedSession, userIds: string[]) {
  const today = await sessionToday(s);
  const eligible = new Set(
    (
      await usersWithPermission(s.tx, s.actor.orgId, p['recruitment.interview.participate'], today)
    ).map((u) => u.id),
  );
  if (!userIds.every((id) => eligible.has(id))) {
    throw new ValidationError('errors.interviews.panelMember');
  }
}

// ── conflicts ────────────────────────────────────────────────────────────────────────────────────

export interface ConflictView {
  interviewId: string;
  /** `panel`: a member is in another interview then; `candidate`: the candidate has one. */
  kind: 'panel' | 'candidate';
  userId: string | null;
  personName: string | null;
  roundName: string;
  localDate: string;
  localTime: string;
  localEndTime: string;
}

async function conflictsFor(
  s: ScopedSession,
  input: {
    startsAt: Date;
    endsAt: Date;
    panelUserIds: string[];
    candidateId: string;
    ignoreInterviewId?: string | undefined;
  },
): Promise<ConflictView[]> {
  const orgId = s.actor.orgId;
  const zone = await orgZone(s.tx, orgId);
  const windowStart = addMinutes(input.startsAt, -12 * 60);
  const windowEnd = addMinutes(input.endsAt, 12 * 60);
  const rows = await s.tx
    .select({
      id: interviews.id,
      candidateId: interviews.candidateId,
      roundName: interviews.roundName,
      startsAt: interviews.startsAt,
      endsAt: interviews.endsAt,
      userId: interviewPanel.userId,
    })
    .from(interviews)
    .leftJoin(
      interviewPanel,
      and(eq(interviewPanel.interviewId, interviews.id), isNull(interviewPanel.removedAt)),
    )
    .where(
      and(
        eq(interviews.orgId, orgId),
        eq(interviews.status, 'scheduled'),
        gte(interviews.endsAt, windowStart),
        lt(interviews.startsAt, windowEnd),
      ),
    );
  const busy: (BusyEntry & { kind: 'panel' | 'candidate'; roundName: string })[] = [];
  for (const r of rows) {
    if (r.userId && input.panelUserIds.includes(r.userId)) {
      busy.push({
        interviewId: r.id,
        userId: r.userId,
        startsAt: r.startsAt,
        endsAt: r.endsAt,
        kind: 'panel',
        roundName: r.roundName,
      });
    }
    if (r.candidateId === input.candidateId) {
      busy.push({
        interviewId: r.id,
        userId: null,
        startsAt: r.startsAt,
        endsAt: r.endsAt,
        kind: 'candidate',
        roundName: r.roundName,
      });
    }
  }
  const found = findConflicts({ startsAt: input.startsAt, endsAt: input.endsAt }, busy, {
    ...(input.ignoreInterviewId ? { ignoreInterviewId: input.ignoreInterviewId } : {}),
  });
  const names = await userNames(
    s.tx,
    orgId,
    found.map((c) => c.userId).filter((x): x is string => x !== null),
  );
  return found.map((c) => {
    const meta = busy.find((b) => b.interviewId === c.interviewId && b.userId === c.userId)!;
    const start = utcToZoned(c.startsAt, zone);
    return {
      interviewId: c.interviewId,
      kind: meta.kind,
      userId: c.userId,
      personName: c.userId ? (names.get(c.userId) ?? null) : null,
      roundName: meta.roundName,
      localDate: start.date,
      localTime: start.time,
      localEndTime: utcToZoned(c.endsAt, zone).time,
    };
  });
}

export const conflictQuerySchema = z.object({
  applicationId: z.uuid(),
  date: z.string().regex(DATE_RE),
  time: z.string().regex(TIME_RE),
  durationMinutes: z.number().int().min(10).max(480),
  panelUserIds: z.array(z.uuid()).max(8),
  ignoreInterviewId: z.uuid().optional(),
});

/** The warning shown while the form is filled in: who is busy then. */
export async function previewConflicts(
  s: ScopedSession,
  raw: z.input<typeof conflictQuerySchema>,
): Promise<ConflictView[]> {
  requireStaff(s);
  const input = conflictQuerySchema.parse(raw);
  const ctx = await loadApplicationFor(s, input.applicationId, p['recruitment.interview.manage']);
  const startsAt = zonedToUtc(input.date, input.time, await orgZone(s.tx, s.actor.orgId));
  if (!startsAt) return [];
  return conflictsFor(s, {
    startsAt,
    endsAt: addMinutes(startsAt, input.durationMinutes),
    panelUserIds: input.panelUserIds,
    candidateId: ctx.candidateId,
    ignoreInterviewId: input.ignoreInterviewId,
  });
}

// ── views ────────────────────────────────────────────────────────────────────────────────────────

export interface InterviewView {
  id: string;
  applicationId: string;
  applicationNumber: string;
  candidateId: string;
  candidateName: string;
  /** They were e-mailed a calendar invitation, so their calendar holds this interview. */
  candidateInvited: boolean;
  /** Cancelled, and the cancellation never reached them: it is still in their calendar. */
  candidateStillHolds: boolean;
  openingId: string;
  openingTitle: string;
  roundName: string;
  status: InterviewStatus;
  mode: InterviewMode;
  location: string | null;
  videoLink: string | null;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  timeZone: string;
  localDate: string;
  localTime: string;
  localEndTime: string;
  candidateResponse: 'pending' | 'confirmed' | 'reschedule_requested';
  candidateResponseNote: string | null;
  sequence: number;
  panel: { userId: string; name: string; isLead: boolean }[];
  scorecards: { submitted: number; total: number };
  actions: InterviewAction[];
}

async function toViews(s: ScopedSession, rows: InterviewRow[]): Promise<InterviewView[]> {
  if (rows.length === 0) return [];
  const orgId = s.actor.orgId;
  const ids = rows.map((r) => r.id);
  const panel = await s.tx
    .select()
    .from(interviewPanel)
    .where(and(inArray(interviewPanel.interviewId, ids), isNull(interviewPanel.removedAt)));
  const cards = await s.tx
    .select({
      interviewId: interviewScorecards.interviewId,
      status: interviewScorecards.status,
      userId: interviewScorecards.interviewerUserId,
    })
    .from(interviewScorecards)
    .where(inArray(interviewScorecards.interviewId, ids));
  const apps = await s.tx
    .select({ id: applications.id, number: applications.number, name: applications.fullName })
    .from(applications)
    .where(inArray(applications.id, [...new Set(rows.map((r) => r.applicationId))]));
  const titles = await s.tx
    .select({ id: jobOpenings.id, title: jobOpenings.publicTitle })
    .from(jobOpenings)
    .where(inArray(jobOpenings.id, [...new Set(rows.map((r) => r.openingId))]));
  const names = await userNames(
    s.tx,
    orgId,
    panel.map((m) => m.userId),
  );
  const calendars = await candidateCalendars(s.tx, orgId, rows);
  return rows.map((r) => {
    const members = panel.filter((m) => m.interviewId === r.id);
    const done = cards.filter(
      (c) =>
        c.interviewId === r.id &&
        c.status === 'submitted' &&
        members.some((m) => m.userId === c.userId),
    ).length;
    const app = apps.find((a) => a.id === r.applicationId);
    const start = utcToZoned(r.startsAt, r.timeZone);
    return {
      id: r.id,
      applicationId: r.applicationId,
      applicationNumber: app?.number ?? '',
      candidateId: r.candidateId,
      candidateName: app?.name ?? '',
      candidateInvited: calendars.invited.has(r.id),
      candidateStillHolds:
        r.status === 'cancelled' && calendars.invited.has(r.id) && !calendars.withdrawn.has(r.id),
      openingId: r.openingId,
      openingTitle: titles.find((t) => t.id === r.openingId)?.title ?? '',
      roundName: r.roundName,
      status: r.status as InterviewStatus,
      mode: r.mode as InterviewMode,
      location: r.location,
      videoLink: r.videoLink,
      startsAt: r.startsAt.toISOString(),
      endsAt: r.endsAt.toISOString(),
      durationMinutes: r.durationMinutes,
      timeZone: r.timeZone,
      localDate: start.date,
      localTime: start.time,
      localEndTime: utcToZoned(r.endsAt, r.timeZone).time,
      candidateResponse: r.candidateResponse as InterviewView['candidateResponse'],
      candidateResponseNote: r.candidateResponseNote,
      sequence: r.sequence,
      panel: members
        .map((m) => ({ userId: m.userId, name: names.get(m.userId) ?? '', isLead: m.isLead }))
        .sort((a, b) => Number(b.isLead) - Number(a.isLead) || a.name.localeCompare(b.name)),
      scorecards: { submitted: done, total: members.length },
      actions: allowedActions(r.status as InterviewStatus),
    };
  });
}

export const listFilterSchema = z.object({
  /** Business dates in the organisation's zone, both inclusive. */
  from: z.string().regex(DATE_RE).optional(),
  to: z.string().regex(DATE_RE).optional(),
  status: z.enum(['scheduled', 'completed', 'cancelled', 'no_show']).optional(),
  applicationId: z.uuid().optional(),
  openingId: z.uuid().optional(),
});
export type ListFilter = z.input<typeof listFilterSchema>;

/** Interviews in the viewer's scope (the HR calendar and an application's list). */
export async function listInterviews(
  s: ScopedSession,
  raw: ListFilter = {},
): Promise<{ timeZone: string; items: InterviewView[] }> {
  const filter = listFilterSchema.parse(raw);
  const scope = await s.where(interviewsResource, p['recruitment.interview.read']);
  const zone = await orgZone(s.tx, s.actor.orgId);
  const from = filter.from ? zonedToUtc(filter.from, '00:00', zone) : null;
  const to = filter.to ? zonedToUtc(addDaysISO(filter.to, 1), '00:00', zone) : null;
  const rows = await s.tx
    .select()
    .from(interviews)
    .where(
      and(
        scope,
        from ? gte(interviews.startsAt, from) : undefined,
        to ? lt(interviews.startsAt, to) : undefined,
        filter.status ? eq(interviews.status, filter.status) : undefined,
        filter.applicationId ? eq(interviews.applicationId, filter.applicationId) : undefined,
        filter.openingId ? eq(interviews.openingId, filter.openingId) : undefined,
      ),
    )
    .orderBy(asc(interviews.startsAt))
    .limit(500);
  return { timeZone: zone, items: await toViews(s, rows) };
}

/** The interviews of the signed-in panel member, soonest first. Panel membership is the access rule. */
export async function listMyInterviews(
  s: ScopedSession,
  options: { when?: 'upcoming' | 'past' | 'all' } = {},
): Promise<{
  timeZone: string;
  items: (InterviewView & { mine: 'none' | 'draft' | 'submitted' })[];
}> {
  const userId = requireStaff(s);
  const orgId = s.actor.orgId;
  const when = options.when ?? 'upcoming';
  const rows = await s.tx
    .select({ i: interviews })
    .from(interviews)
    .innerJoin(
      interviewPanel,
      and(
        eq(interviewPanel.interviewId, interviews.id),
        eq(interviewPanel.userId, userId),
        isNull(interviewPanel.removedAt),
      ),
    )
    .where(
      and(
        eq(interviews.orgId, orgId),
        when === 'upcoming'
          ? and(
              gte(interviews.endsAt, sql`now() - interval '2 hours'`),
              ne(interviews.status, 'cancelled'),
            )
          : when === 'past'
            ? lt(interviews.endsAt, sql`now() - interval '2 hours'`)
            : undefined,
      ),
    )
    .orderBy(when === 'past' ? desc(interviews.startsAt) : asc(interviews.startsAt))
    .limit(200);
  const views = await toViews(
    s,
    rows.map((r) => r.i),
  );
  const mine = await s.tx
    .select({ interviewId: interviewScorecards.interviewId, status: interviewScorecards.status })
    .from(interviewScorecards)
    .where(
      and(
        eq(interviewScorecards.interviewerUserId, userId),
        inArray(
          interviewScorecards.interviewId,
          views.length ? views.map((v) => v.id) : [randomUUID()],
        ),
      ),
    );
  return {
    timeZone: await orgZone(s.tx, orgId),
    // The panel sees a candidate's name and profile, never their phone or e-mail.
    items: views.map((v) => ({
      ...v,
      mine: (mine.find((m) => m.interviewId === v.id)?.status ?? 'none') as
        'none' | 'draft' | 'submitted',
    })),
  };
}

/** An interview the viewer may open: in HR scope, or as a panel member. Null level = no access. */
export async function loadInterviewFor(
  s: ScopedSession,
  interviewId: string,
): Promise<{ row: InterviewRow; level: 'hr' | 'panel'; manage: boolean; member: boolean }> {
  const orgId = s.actor.orgId;
  const [row] = await s.tx
    .select()
    .from(interviews)
    .where(and(eq(interviews.orgId, orgId), eq(interviews.id, interviewId)));
  if (!row) throw new NotFoundError();
  const userId = s.actor.userId;
  const [seat] = userId
    ? await s.tx
        .select({ userId: interviewPanel.userId })
        .from(interviewPanel)
        .where(
          and(
            eq(interviewPanel.interviewId, interviewId),
            eq(interviewPanel.userId, userId),
            isNull(interviewPanel.removedAt),
          ),
        )
    : [];
  const member = Boolean(seat) && hasPermission(s.actor, p['recruitment.interview.participate']);
  let hr = false;
  let manage = false;
  if (hasPermission(s.actor, p['recruitment.interview.read'])) {
    const scope = await s.where(interviewsResource, p['recruitment.interview.read']);
    const [visible] = await s.tx
      .select({ id: interviews.id })
      .from(interviews)
      .where(and(scope, eq(interviews.id, interviewId)));
    hr = Boolean(visible);
  }
  if (hr && hasPermission(s.actor, p['recruitment.interview.manage'])) {
    const scope = await s.where(interviewsResource, p['recruitment.interview.manage']);
    const [ok] = await s.tx
      .select({ id: interviews.id })
      .from(interviews)
      .where(and(scope, eq(interviews.id, interviewId)));
    manage = Boolean(ok);
  }
  if (!hr && !member) throw new NotFoundError();
  return { row, level: hr ? 'hr' : 'panel', manage, member };
}

export interface InterviewDetail extends InterviewView {
  notes: string | null;
  createdBy: string | null;
  can: { manage: boolean };
  history: {
    id: string;
    kind: string;
    at: string;
    actorName: string | null;
    detail: Record<string, unknown>;
  }[];
}

/** One interview with its history, for HR (and the panel, without internal-only changes hidden). */
export async function getInterview(
  s: ScopedSession,
  interviewId: string,
): Promise<InterviewDetail> {
  const access = await loadInterviewFor(s, interviewId);
  const [view] = await toViews(s, [access.row]);
  const events = await s.tx
    .select()
    .from(interviewEventRows)
    .where(eq(interviewEventRows.interviewId, interviewId))
    .orderBy(desc(interviewEventRows.createdAt));
  const names = await userNames(
    s.tx,
    s.actor.orgId,
    events.map((e) => e.actorUserId).filter((x): x is string => x !== null),
  );
  return {
    ...view!,
    notes: access.row.notes,
    createdBy: access.row.createdBy,
    can: { manage: access.manage },
    history: events.map((e) => ({
      id: e.id,
      kind: e.kind,
      at: e.createdAt.toISOString(),
      actorName: e.actorUserId ? (names.get(e.actorUserId) ?? null) : null,
      detail: e.detail,
    })),
  };
}

// ── schedule, reschedule, cancel ─────────────────────────────────────────────────────────────────

const httpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => /^https?:\/\/[^\s]+$/i.test(v), { message: 'link' });

const details = {
  date: z.string().regex(DATE_RE),
  time: z.string().regex(TIME_RE),
  durationMinutes: z.number().int().min(10).max(480).optional(),
  mode: z.enum(INTERVIEW_MODES).optional(),
  location: z.string().trim().max(200).nullish(),
  videoLink: httpUrl.nullish(),
  notes: z.string().trim().max(1000).nullish(),
  acknowledgeConflicts: z.boolean().default(false),
  notifyCandidate: z.boolean().default(true),
};

export const scheduleSchema = z.object({
  applicationId: z.uuid(),
  roundId: z.uuid().nullish(),
  /** Used when no round is chosen (a one-off conversation). */
  roundName: z.string().trim().min(2).max(80).optional(),
  panel: panelSchema,
  ...details,
});
export type ScheduleInput = z.input<typeof scheduleSchema>;

export const rescheduleSchema = z.object({
  interviewId: z.uuid(),
  panel: panelSchema.optional(),
  reason: z.string().trim().max(300).nullish(),
  ...details,
});
export type RescheduleInput = z.input<typeof rescheduleSchema>;

export type ChangeResult =
  | { done: false; conflicts: ConflictView[] }
  | {
      done: true;
      id: string;
      conflicts: ConflictView[];
      candidateNotice: CandidateNotice | 'off';
      /** For a refused message: the error's code, so the screen can say why. */
      candidateReason: string | null;
    };

function checkPlace(mode: InterviewMode, location: string | null, videoLink: string | null) {
  if (mode === 'in_person' && !location)
    throw new ValidationError('errors.interviews.locationRequired');
  if (mode === 'video' && !videoLink) throw new ValidationError('errors.interviews.linkRequired');
}

async function instantOf(
  s: ScopedSession,
  date: string,
  time: string,
): Promise<{ at: Date; zone: string }> {
  const zone = await orgZone(s.tx, s.actor.orgId);
  const at = zonedToUtc(date, time, zone);
  if (!at) throw new ValidationError('errors.interviews.badTime');
  if (at.getTime() <= Date.now()) throw new ValidationError('errors.interviews.inPast');
  return { at, zone };
}

const whenText = (at: Date, zone: string) => {
  const d = describeInstant(at, zone);
  return `${d.date}, ${d.time} ${d.zone}`;
};

function candidateValues(
  row: Pick<
    InterviewRow,
    'roundName' | 'mode' | 'location' | 'videoLink' | 'startsAt' | 'timeZone'
  >,
) {
  const d = describeInstant(row.startsAt, row.timeZone);
  const mode = row.mode as InterviewMode;
  return {
    interviewRound: row.roundName,
    interviewDate: d.date,
    interviewTime: `${d.time} ${d.zone}`,
    interviewMode: MODE_TEXT[mode],
    interviewPlace:
      mode === 'in_person'
        ? (row.location ?? '')
        : mode === 'video'
          ? (row.videoLink ?? '')
          : 'We will call you on the number you gave us',
    portalLink: portalLink(),
  };
}

async function addEvent(
  s: ScopedSession,
  row: Pick<InterviewRow, 'id' | 'applicationId'>,
  kind: string,
  detail: Record<string, unknown> = {},
) {
  await s.tx.insert(interviewEventRows).values({
    orgId: s.actor.orgId,
    interviewId: row.id,
    applicationId: row.applicationId,
    kind,
    actorUserId: s.actor.userId,
    detail,
  });
}

/** Moves the card to the interview stage; a person without the pipeline permission still schedules (the move is the system's). */
async function moveToInterviewStage(
  s: ScopedSession,
  ctx: Awaited<ReturnType<typeof loadApplicationFor>>,
) {
  if (!['new', 'screening', 'on_hold'].includes(ctx.stageKind)) return;
  const mover = hasPermission(s.actor, p['recruitment.pipeline.manage']) ? s : trustedSession(s);
  await moveApplication(
    mover,
    { applicationId: ctx.application.id, toKind: 'interview' },
    { via: 'service' },
  );
}

/**
 * Schedules an interview. Conflicts with other interviews are returned as a warning: nothing is
 * written until the caller sends the request again with `acknowledgeConflicts`.
 */
export async function scheduleInterview(
  s: ScopedSession,
  raw: ScheduleInput,
): Promise<ChangeResult> {
  requireStaff(s);
  const input = scheduleSchema.parse(raw);
  const orgId = s.actor.orgId;
  const ctx = await loadApplicationFor(s, input.applicationId, p['recruitment.interview.manage']);
  if (['rejected', 'withdrawn', 'hired'].includes(ctx.stageKind)) {
    throw new ValidationError('errors.interviews.applicationClosed');
  }
  let round: typeof interviewRounds.$inferSelect | undefined;
  if (input.roundId) {
    [round] = await s.tx
      .select()
      .from(interviewRounds)
      .where(
        and(
          eq(interviewRounds.orgId, orgId),
          eq(interviewRounds.id, input.roundId),
          eq(interviewRounds.active, true),
        ),
      );
    if (!round) throw new ValidationError('errors.interviews.round.unknown');
  }
  const roundName = round?.name ?? input.roundName;
  if (!roundName) throw new ValidationError('errors.interviews.round.required');
  const mode = (input.mode ?? round?.mode ?? 'video') as InterviewMode;
  const durationMinutes = input.durationMinutes ?? round?.durationMinutes ?? 45;
  const location = input.location?.trim() || null;
  const videoLink = input.videoLink?.trim() || null;
  checkPlace(mode, location, videoLink);
  await assertPanelEligible(
    s,
    input.panel.map((m) => m.userId),
  );
  const { at, zone } = await instantOf(s, input.date, input.time);
  const endsAt = addMinutes(at, durationMinutes);

  const conflicts = await conflictsFor(s, {
    startsAt: at,
    endsAt,
    panelUserIds: input.panel.map((m) => m.userId),
    candidateId: ctx.candidateId,
  });
  if (conflicts.length > 0 && !input.acknowledgeConflicts) return { done: false, conflicts };

  const today = await sessionToday(s);
  const template = await resolveScorecardTemplate(s.tx, orgId, {
    roundTemplateId: round?.scorecardTemplateId ?? null,
    positionId: ctx.positionId,
    today,
  });
  const id = randomUUID();
  const [row] = await s.tx
    .insert(interviews)
    .values({
      id,
      orgId,
      applicationId: ctx.application.id,
      openingId: ctx.openingId,
      candidateId: ctx.candidateId,
      departmentId: ctx.application.departmentId,
      legalEntityId: ctx.application.legalEntityId,
      roundId: round?.id ?? null,
      roundName,
      startsAt: at,
      endsAt,
      durationMinutes,
      timeZone: zone,
      mode,
      location,
      videoLink,
      notes: input.notes?.trim() || null,
      uid: `${id}@interviews.solarhr`,
      sequence: 0,
      scorecardTemplateId: template?.templateId ?? null,
      scorecardSnapshot: template
        ? {
            scaleMin: template.scaleMin,
            scaleMax: template.scaleMax,
            scaleLabels: template.scaleLabels,
            competencies: template.competencies,
          }
        : null,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  const leadId = input.panel.find((m) => m.isLead)?.userId ?? input.panel[0]!.userId;
  await s.tx.insert(interviewPanel).values(
    input.panel.map((m) => ({
      interviewId: id,
      userId: m.userId,
      orgId,
      isLead: m.userId === leadId,
      addedBy: s.actor.userId,
    })),
  );
  await addEvent(s, row!, 'scheduled', { roundName, at: at.toISOString(), mode });
  await s.audit({
    action: 'recruitment.interview.schedule',
    entityType: 'recruitment.interview',
    entityId: id,
    after: {
      applicationId: ctx.application.id,
      roundName,
      startsAt: at.toISOString(),
      mode,
      panel: input.panel.length,
      status: 'scheduled',
    },
  });
  await moveToInterviewStage(s, ctx);

  await notifyQuietly(
    s,
    interviewEvents.scheduled,
    input.panel.map((m) => m.userId),
    {
      candidateName: ctx.application.fullName,
      roundName,
      when: whenText(at, zone),
      openingTitle: ctx.openingTitle,
    },
    interviewPath(id),
    inviteAttachment(await staffInvite(s, row!)),
  );
  const told = input.notifyCandidate
    ? await messageCandidateWithReason(
        s,
        ctx.application,
        INTERVIEW_MESSAGE_KEYS.scheduled,
        candidateValues(row!),
        await candidateAttachment(s, ctx, row!),
      )
    : null;
  return {
    done: true,
    id,
    conflicts,
    candidateNotice: told?.notice ?? 'off',
    candidateReason: told?.reason ?? null,
  };
}

async function lockInterview(s: ScopedSession, interviewId: string) {
  const { row, manage } = await loadInterviewFor(s, interviewId);
  if (!manage) throw new AccessDeniedError();
  const [locked] = await s.tx
    .select()
    .from(interviews)
    .where(eq(interviews.id, row.id))
    .for('update');
  return locked!;
}

/** Moves an interview (and optionally changes its panel or place). The same UID goes out with a higher sequence. */
export async function rescheduleInterview(
  s: ScopedSession,
  raw: RescheduleInput,
): Promise<ChangeResult> {
  requireStaff(s);
  const input = rescheduleSchema.parse(raw);
  const orgId = s.actor.orgId;
  const current = await lockInterview(s, input.interviewId);
  const status = nextStatus(current.status as InterviewStatus, 'reschedule');
  if (!status) throw new ConflictError('errors.interviews.cannotReschedule');
  const ctx = await loadApplicationFor(s, current.applicationId, p['recruitment.interview.manage']);
  const mode = (input.mode ?? current.mode) as InterviewMode;
  const durationMinutes = input.durationMinutes ?? current.durationMinutes;
  const location = input.location === undefined ? current.location : input.location?.trim() || null;
  const videoLink =
    input.videoLink === undefined ? current.videoLink : input.videoLink?.trim() || null;
  checkPlace(mode, location, videoLink);
  const { at, zone } = await instantOf(s, input.date, input.time);
  const endsAt = addMinutes(at, durationMinutes);

  const existing = await s.tx
    .select()
    .from(interviewPanel)
    .where(and(eq(interviewPanel.interviewId, current.id), isNull(interviewPanel.removedAt)));
  const panelIds = input.panel ? input.panel.map((m) => m.userId) : existing.map((m) => m.userId);
  if (input.panel) await assertPanelEligible(s, panelIds);
  const conflicts = await conflictsFor(s, {
    startsAt: at,
    endsAt,
    panelUserIds: panelIds,
    candidateId: current.candidateId,
    ignoreInterviewId: current.id,
  });
  if (conflicts.length > 0 && !input.acknowledgeConflicts) return { done: false, conflicts };

  const [row] = await s.tx
    .update(interviews)
    .set({
      startsAt: at,
      endsAt,
      durationMinutes,
      timeZone: zone,
      mode,
      location,
      videoLink,
      notes: input.notes === undefined ? current.notes : input.notes?.trim() || null,
      status,
      sequence: current.sequence + 1,
      // The new time needs the candidate's answer again.
      candidateResponse: 'pending',
      candidateResponseNote: null,
      candidateRespondedAt: null,
      updatedBy: s.actor.userId,
    })
    .where(eq(interviews.id, current.id))
    .returning();

  let added: string[] = [];
  let removed: string[] = [];
  if (input.panel) {
    const nextIds = new Set(panelIds);
    const leadId = input.panel.find((m) => m.isLead)?.userId ?? input.panel[0]!.userId;
    const had = new Map(existing.map((m) => [m.userId, m]));
    removed = existing.filter((m) => !nextIds.has(m.userId)).map((m) => m.userId);
    added = panelIds.filter((id) => !had.has(id));
    if (removed.length > 0) {
      await s.tx
        .update(interviewPanel)
        .set({ removedAt: new Date() })
        .where(
          and(eq(interviewPanel.interviewId, current.id), inArray(interviewPanel.userId, removed)),
        );
    }
    for (const member of input.panel) {
      await s.tx
        .insert(interviewPanel)
        .values({
          interviewId: current.id,
          userId: member.userId,
          orgId,
          isLead: member.userId === leadId,
          addedBy: s.actor.userId,
        })
        .onConflictDoUpdate({
          target: [interviewPanel.interviewId, interviewPanel.userId],
          set: { removedAt: null, isLead: member.userId === leadId },
        });
    }
  }
  await addEvent(s, current, 'rescheduled', {
    from: current.startsAt.toISOString(),
    to: at.toISOString(),
    sequence: row!.sequence,
    ...(input.reason ? { reason: input.reason } : {}),
  });
  await s.audit({
    action: 'recruitment.interview.reschedule',
    entityType: 'recruitment.interview',
    entityId: current.id,
    before: {
      status: current.status,
      startsAt: current.startsAt.toISOString(),
      sequence: current.sequence,
    },
    after: { status, startsAt: at.toISOString(), sequence: row!.sequence },
  });
  const vars = {
    candidateName: ctx.application.fullName,
    roundName: current.roundName,
    when: whenText(at, zone),
    openingTitle: ctx.openingTitle,
  };
  const stay = panelIds.filter((id) => !added.includes(id));
  const invite = inviteAttachment(await staffInvite(s, row!));
  await notifyQuietly(
    s,
    interviewEvents.rescheduled,
    stay,
    vars,
    interviewPath(current.id),
    invite,
  );
  await notifyQuietly(s, interviewEvents.scheduled, added, vars, interviewPath(current.id), invite);
  await notifyQuietly(
    s,
    interviewEvents.cancelled,
    removed,
    { ...vars, when: whenText(current.startsAt, current.timeZone) },
    interviewPath(current.id),
    // Taken off the panel: the same entry, withdrawn from their calendar.
    inviteAttachment(await staffInvite(s, { ...row!, status: 'cancelled' })),
  );
  const told = input.notifyCandidate
    ? await messageCandidateWithReason(
        s,
        ctx.application,
        INTERVIEW_MESSAGE_KEYS.rescheduled,
        candidateValues(row!),
        await candidateAttachment(s, ctx, row!),
      )
    : null;
  return {
    done: true,
    id: current.id,
    conflicts,
    candidateNotice: told?.notice ?? 'off',
    candidateReason: told?.reason ?? null,
  };
}

export const cancelSchema = z.object({
  interviewId: z.uuid(),
  reason: z.string().trim().min(3).max(300),
  notifyCandidate: z.boolean().default(true),
});

/** Cancels an interview: the calendar entry is withdrawn (same UID, higher sequence). */
export async function cancelInterview(
  s: ScopedSession,
  raw: z.input<typeof cancelSchema>,
): Promise<{ candidateNotice: CandidateNotice | 'off'; candidateReason: string | null }> {
  requireStaff(s);
  const input = cancelSchema.parse(raw);
  const current = await lockInterview(s, input.interviewId);
  const status = nextStatus(current.status as InterviewStatus, 'cancel');
  if (!status) throw new ConflictError('errors.interviews.cannotCancel');
  const ctx = await loadApplicationFor(s, current.applicationId, p['recruitment.interview.manage']);
  const [row] = await s.tx
    .update(interviews)
    .set({
      status,
      cancelReason: input.reason,
      sequence: current.sequence + 1,
      updatedBy: s.actor.userId,
    })
    .where(eq(interviews.id, current.id))
    .returning();
  await addEvent(s, current, 'cancelled', { reason: input.reason, sequence: row!.sequence });
  await s.audit({
    action: 'recruitment.interview.cancel',
    entityType: 'recruitment.interview',
    entityId: current.id,
    before: { status: current.status, sequence: current.sequence },
    after: { status, sequence: row!.sequence, reason: input.reason },
  });
  const panel = await s.tx
    .select({ userId: interviewPanel.userId })
    .from(interviewPanel)
    .where(and(eq(interviewPanel.interviewId, current.id), isNull(interviewPanel.removedAt)));
  await notifyQuietly(
    s,
    interviewEvents.cancelled,
    panel.map((m) => m.userId),
    {
      candidateName: ctx.application.fullName,
      roundName: current.roundName,
      when: whenText(current.startsAt, current.timeZone),
      openingTitle: ctx.openingTitle,
    },
    interviewPath(current.id),
    inviteAttachment(await staffInvite(s, row!)),
  );
  const told = input.notifyCandidate
    ? await messageCandidateWithReason(
        s,
        ctx.application,
        INTERVIEW_MESSAGE_KEYS.cancelled,
        candidateValues(current),
        await candidateAttachment(s, ctx, row!),
      )
    : null;
  return { candidateNotice: told?.notice ?? 'off', candidateReason: told?.reason ?? null };
}

async function simpleChange(
  s: ScopedSession,
  interviewId: string,
  action: 'no_show' | 'complete',
  note?: string | null,
) {
  requireStaff(s);
  const current = await lockInterview(s, interviewId);
  const status = nextStatus(current.status as InterviewStatus, action);
  if (!status) throw new ConflictError('errors.interviews.cannotChange');
  await s.tx
    .update(interviews)
    .set({ status, updatedBy: s.actor.userId })
    .where(eq(interviews.id, current.id));
  await addEvent(s, current, status, note ? { note } : {});
  await s.audit({
    action: `recruitment.interview.${action}`,
    entityType: 'recruitment.interview',
    entityId: current.id,
    before: { status: current.status },
    after: { status },
  });
}

/** The candidate did not come. The interview can be scheduled again. */
export const markNoShow = (s: ScopedSession, interviewId: string, note?: string | null) =>
  simpleChange(s, interviewId, 'no_show', note);

export const completeInterview = (s: ScopedSession, interviewId: string) =>
  simpleChange(s, interviewId, 'complete');

/** Called when the last panel member submits: the interview is complete and the scheduler is told. */
export async function completeWhenAllSubmitted(
  s: ScopedSession,
  interviewId: string,
  vars: { candidateName: string; roundName: string; openingTitle: string },
): Promise<boolean> {
  const [row] = await s.tx
    .select()
    .from(interviews)
    .where(eq(interviews.id, interviewId))
    .for('update');
  if (!row || row.status !== 'scheduled') return false;
  const panel = await s.tx
    .select({ userId: interviewPanel.userId })
    .from(interviewPanel)
    .where(and(eq(interviewPanel.interviewId, interviewId), isNull(interviewPanel.removedAt)));
  const submitted = await s.tx
    .select({ userId: interviewScorecards.interviewerUserId })
    .from(interviewScorecards)
    .where(
      and(
        eq(interviewScorecards.interviewId, interviewId),
        eq(interviewScorecards.status, 'submitted'),
      ),
    );
  const done = new Set(submitted.map((c) => c.userId));
  if (panel.length === 0 || !panel.every((m) => done.has(m.userId))) return false;
  await s.tx.update(interviews).set({ status: 'completed' }).where(eq(interviews.id, interviewId));
  await addEvent(s, row, 'completed', { by: 'all_scorecards_submitted' });
  await s.audit({
    action: 'recruitment.interview.complete',
    entityType: 'recruitment.interview',
    entityId: interviewId,
    before: { status: 'scheduled' },
    after: { status: 'completed', by: 'all_scorecards_submitted' },
  });
  if (row.createdBy) {
    await notifyQuietly(
      s,
      interviewEvents.allSubmitted,
      [row.createdBy],
      vars,
      interviewPath(interviewId),
    );
  }
  return true;
}

// ── the candidate's side ─────────────────────────────────────────────────────────────────────────

export interface MyInterview {
  id: string;
  applicationId: string;
  applicationNumber: string;
  openingTitle: string;
  roundName: string;
  status: InterviewStatus;
  startsAt: string;
  localDate: string;
  localTime: string;
  localEndTime: string;
  timeZone: string;
  durationMinutes: number;
  mode: InterviewMode;
  location: string | null;
  videoLink: string | null;
  response: 'pending' | 'confirmed' | 'reschedule_requested';
  responseNote: string | null;
}

function requireCandidate(actor: Actor): string {
  if (actor.userType !== 'candidate' || !actor.userId) throw new AccessDeniedError();
  return actor.userId;
}

/** The candidate's own interviews (and nobody else's): time, mode, place or link; never the panel or internal notes. */
export async function listMyInterviewsAsCandidate(
  db: Database,
  actor: Actor,
): Promise<MyInterview[]> {
  const userId = requireCandidate(actor);
  return withScope(db, actor, async (s) => {
    const rows = await s.tx
      .select({ i: interviews, number: applications.number, title: jobOpenings.publicTitle })
      .from(interviews)
      .innerJoin(applications, eq(applications.id, interviews.applicationId))
      .innerJoin(jobOpenings, eq(jobOpenings.id, interviews.openingId))
      .where(
        and(
          eq(interviews.orgId, actor.orgId),
          eq(applications.candidateUserId, userId),
          gte(interviews.startsAt, sql`now() - interval '30 days'`),
        ),
      )
      .orderBy(asc(interviews.startsAt))
      .limit(30);
    return rows.map(({ i, number, title }) => {
      const start = utcToZoned(i.startsAt, i.timeZone);
      const live = i.status !== 'cancelled';
      return {
        id: i.id,
        applicationId: i.applicationId,
        applicationNumber: number,
        openingTitle: title,
        roundName: i.roundName,
        status: i.status as InterviewStatus,
        startsAt: i.startsAt.toISOString(),
        localDate: start.date,
        localTime: start.time,
        localEndTime: utcToZoned(i.endsAt, i.timeZone).time,
        timeZone: i.timeZone,
        durationMinutes: i.durationMinutes,
        mode: i.mode as InterviewMode,
        location: live ? i.location : null,
        videoLink: live ? i.videoLink : null,
        response: i.candidateResponse as MyInterview['response'],
        responseNote: i.candidateResponseNote,
      };
    });
  });
}

export const respondSchema = z.object({
  interviewId: z.uuid(),
  response: z.enum(['confirmed', 'reschedule_requested']),
  note: z.string().trim().max(300).nullish(),
});

/** The candidate confirms the time or asks for another. HR and the lead are told; nothing is moved automatically. */
export async function respondToInterview(
  db: Database,
  actor: Actor,
  raw: z.input<typeof respondSchema>,
): Promise<void> {
  const userId = requireCandidate(actor);
  const input = respondSchema.parse(raw);
  await withScope(db, actor, async (s) => {
    const [found] = await s.tx
      .select({ i: interviews, name: applications.fullName, title: jobOpenings.publicTitle })
      .from(interviews)
      .innerJoin(applications, eq(applications.id, interviews.applicationId))
      .innerJoin(jobOpenings, eq(jobOpenings.id, interviews.openingId))
      .where(
        and(
          eq(interviews.orgId, actor.orgId),
          eq(interviews.id, input.interviewId),
          eq(applications.candidateUserId, userId),
        ),
      )
      .for('update', { of: interviews });
    if (!found) throw new NotFoundError();
    if (found.i.status !== 'scheduled') throw new ConflictError('errors.interviews.cannotRespond');
    await s.tx
      .update(interviews)
      .set({
        candidateResponse: input.response,
        candidateResponseNote:
          input.response === 'reschedule_requested' ? (input.note ?? null) : null,
        candidateRespondedAt: new Date(),
      })
      .where(eq(interviews.id, found.i.id));
    await addEvent(s, found.i, input.response, input.note ? { note: input.note } : {});
    await s.audit({
      action: 'recruitment.interview.candidate_response',
      entityType: 'recruitment.interview',
      entityId: found.i.id,
      after: { response: input.response },
    });
    const lead = await s.tx
      .select({ userId: interviewPanel.userId })
      .from(interviewPanel)
      .where(
        and(
          eq(interviewPanel.interviewId, found.i.id),
          eq(interviewPanel.isLead, true),
          isNull(interviewPanel.removedAt),
        ),
      );
    await notifyQuietly(
      s,
      interviewEvents.candidateReplied,
      [...(found.i.createdBy ? [found.i.createdBy] : []), ...lead.map((l) => l.userId)],
      {
        candidateName: found.name,
        roundName: found.i.roundName,
        answer: input.response === 'confirmed' ? 'confirmed the time' : 'asked for another time',
      },
      interviewPath(found.i.id),
    );
  });
}

// ── calendar invites ─────────────────────────────────────────────────────────────────────────────

async function organiserOf(ex: Executor, orgId: string, row: InterviewRow) {
  if (!row.createdBy) return { name: 'SolarHR', email: 'interviews@solarhr.invalid' };
  const [u] = await ex
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(and(eq(users.orgId, orgId), eq(users.id, row.createdBy)));
  return { name: u?.name ?? 'SolarHR', email: u?.email ?? 'interviews@solarhr.invalid' };
}

export interface InviteFile {
  fileName: string;
  ics: string;
}

/** The panel's invite as it stands on this transaction: what a member can also download. */
export async function staffInvite(s: ScopedSession, row: InterviewRow): Promise<InviteFile> {
  const orgId = s.actor.orgId;
  const ctx = await loadApplicationUnscoped(s.tx, orgId, row.applicationId);
  const panel = await s.tx
    .select({ name: users.name, email: users.email })
    .from(interviewPanel)
    .innerJoin(users, eq(users.id, interviewPanel.userId))
    .where(and(eq(interviewPanel.interviewId, row.id), isNull(interviewPanel.removedAt)));
  const organizer = await organiserOf(s.tx, orgId, row);
  const ics = buildInvite({
    uid: row.uid,
    sequence: row.sequence,
    status: row.status as InterviewStatus,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    timeZone: row.timeZone,
    title: `Interview: ${ctx.application.fullName} (${row.roundName})`,
    details: [`Opening: ${ctx.openingTitle}`, `Mode: ${MODE_TEXT[row.mode as InterviewMode]}`],
    location: row.location,
    videoLink: row.videoLink,
    organizer,
    attendees: panel.map((m) => ({ name: m.name, email: m.email })),
    now: new Date(),
  });
  return { fileName: `interview-${row.id.slice(0, 8)}.ics`, ics };
}

/** The invite for a panel member or HR: lists the panel as attendees. */
export async function getStaffInvite(s: ScopedSession, interviewId: string): Promise<InviteFile> {
  const { row } = await loadInterviewFor(s, interviewId);
  return staffInvite(s, row);
}

/** The candidate's own invite: they are the attendee and the panel is not listed. */
async function candidateInvite(
  ex: Executor,
  orgId: string,
  row: InterviewRow,
  candidate: { name: string; email: string | null; openingTitle: string },
): Promise<InviteFile> {
  const [org] = await ex.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, orgId));
  const organizer = await organiserOf(ex, orgId, row);
  const ics = buildInvite({
    uid: row.uid,
    sequence: row.sequence,
    status: row.status as InterviewStatus,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    timeZone: row.timeZone,
    title: `Interview for ${candidate.openingTitle} at ${org?.name ?? 'the company'}`,
    details: [`Round: ${row.roundName}`, `Mode: ${MODE_TEXT[row.mode as InterviewMode]}`],
    location: row.location,
    videoLink: row.videoLink,
    organizer,
    attendees: [{ name: candidate.name, email: candidate.email }],
    now: new Date(),
  });
  return { fileName: `interview-${row.id.slice(0, 8)}.ics`, ics };
}

/** An invite as the attachment of a message. */
export const inviteAttachment = (file: InviteFile) => ({
  filename: file.fileName,
  content: file.ics,
});

/** The candidate's own invite, to go with the message that tells them. */
async function candidateAttachment(s: ScopedSession, ctx: ApplicationContext, row: InterviewRow) {
  return inviteAttachment(
    await candidateInvite(s.tx, s.actor.orgId, row, {
      name: ctx.application.fullName,
      email: ctx.application.email,
      openingTitle: ctx.openingTitle,
    }),
  );
}

/** The invite for the candidate, downloaded from their own account. */
export async function getCandidateInvite(
  db: Database,
  actor: Actor,
  interviewId: string,
): Promise<InviteFile> {
  const userId = requireCandidate(actor);
  return withScope(db, actor, async (s) => {
    const [found] = await s.tx
      .select({
        i: interviews,
        name: applications.fullName,
        email: applications.email,
        title: jobOpenings.publicTitle,
      })
      .from(interviews)
      .innerJoin(applications, eq(applications.id, interviews.applicationId))
      .innerJoin(jobOpenings, eq(jobOpenings.id, interviews.openingId))
      .where(
        and(
          eq(interviews.orgId, actor.orgId),
          eq(interviews.id, interviewId),
          eq(applications.candidateUserId, userId),
        ),
      );
    if (!found) throw new NotFoundError();
    return candidateInvite(s.tx, actor.orgId, found.i, {
      name: found.name,
      email: found.email,
      openingTitle: found.title,
    });
  });
}

/**
 * Which of these interviews the candidate was e-mailed a calendar file for, and which of those
 * they were also e-mailed the cancellation of.
 */
async function candidateCalendars(
  ex: Executor,
  orgId: string,
  rows: readonly InterviewRow[],
): Promise<{ invited: Set<string>; withdrawn: Set<string> }> {
  const sent = await ex
    .select({
      calendar: notificationDeliveryExtras.calendar,
      status: notificationDeliveries.status,
    })
    .from(candidateMessages)
    .innerJoin(
      notificationDeliveryExtras,
      eq(notificationDeliveryExtras.deliveryId, candidateMessages.deliveryId),
    )
    .innerJoin(notificationDeliveries, eq(notificationDeliveries.id, candidateMessages.deliveryId))
    .where(
      and(
        eq(candidateMessages.orgId, orgId),
        inArray(candidateMessages.applicationId, [...new Set(rows.map((r) => r.applicationId))]),
        isNotNull(notificationDeliveryExtras.calendar),
      ),
    );
  const ids = (match: (message: (typeof sent)[number]) => boolean) =>
    new Set(
      rows
        .filter((r) => sent.some((m) => m.calendar!.includes(`UID:${r.uid}`) && match(m)))
        .map((r) => r.id),
    );
  return {
    invited: ids(() => true),
    // A cancellation that expired or was refused never reached them: the warning comes back.
    withdrawn: ids((m) => m.status !== 'failed' && m.calendar!.includes('METHOD:CANCEL')),
  };
}

/**
 * For an interview ended with its application: a candidate who was sent an invitation is sent the
 * cancellation too, so that it leaves their calendar. It is the organisation's own message, so it
 * goes whether or not whoever ended the application may write to candidates. When it cannot go
 * (no template, consent withdrawn, no channel) the interview's history says so, and the candidate
 * record warns that the entry is still in their calendar.
 */
export async function withdrawCandidateInvite(s: ScopedSession, row: InterviewRow): Promise<void> {
  const orgId = s.actor.orgId;
  if (!(await candidateCalendars(s.tx, orgId, [row])).invited.has(row.id)) return;
  // Sent in a colleague's name: a candidate who withdraws is not the author of the reply.
  const actorId = s.actor.userType === 'staff' ? s.actor.userId : row.createdBy;
  let told: CandidateMessage = { notice: 'refused', reason: null };
  if (actorId) {
    const sender = new ScopedSession(
      s.tx,
      { ...systemActor(orgId, s.actor.request), userId: actorId },
      getFieldCipher(),
    );
    const ctx = await loadApplicationUnscoped(s.tx, orgId, row.applicationId);
    told = await messageCandidateWithReason(
      sender,
      ctx.application,
      INTERVIEW_MESSAGE_KEYS.cancelled,
      candidateValues(row),
      await candidateAttachment(sender, ctx, row),
    );
  }
  if (told.notice === 'sent') return;
  await s.tx.insert(interviewEventRows).values({
    orgId,
    interviewId: row.id,
    applicationId: row.applicationId,
    kind: 'candidate_not_told',
    actorUserId: s.actor.userId,
    detail: { notice: told.notice, ...(told.reason ? { code: told.reason } : {}) },
  });
}

/** For the candidate record: the interviews of one application, with who sits on each panel. */
export async function listApplicationInterviews(
  s: ScopedSession,
  applicationId: string,
): Promise<InterviewView[]> {
  await loadApplicationFor(s, applicationId, p['recruitment.interview.read']);
  const rows = await s.tx
    .select()
    .from(interviews)
    .where(and(eq(interviews.orgId, s.actor.orgId), eq(interviews.applicationId, applicationId)))
    .orderBy(asc(interviews.startsAt));
  return toViews(s, rows);
}

export interface SchedulableApplication {
  applicationId: string;
  openingId: string;
  number: string;
  candidateName: string;
  openingTitle: string;
  stageName: string;
}

/** Applications HR may put an interview on (live ones, in the viewer's scope), for the calendar's "Schedule" picker. */
export async function listSchedulableApplications(
  s: ScopedSession,
  options: { search?: string | undefined } = {},
): Promise<SchedulableApplication[]> {
  const scope = await s.where(applicationsResource, p['recruitment.interview.manage']);
  const search = options.search?.trim();
  const rows = await s.tx
    .select({
      id: applications.id,
      openingId: applications.openingId,
      number: applications.number,
      name: applications.fullName,
      title: jobOpenings.publicTitle,
      stage: openingStages.name,
    })
    .from(applications)
    .innerJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
    .innerJoin(openingStages, eq(openingStages.id, applicationPipeline.stageId))
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .where(
      and(
        scope,
        inArray(openingStages.kind, ['new', 'screening', 'interview', 'on_hold', 'offer']),
        search
          ? sql`${applications.fullName} ilike ${`%${search.replace(/[%_\\]/g, '\\$&')}%`}`
          : undefined,
      ),
    )
    .orderBy(asc(applications.fullName))
    .limit(100);
  return rows.map((r) => ({
    applicationId: r.id,
    openingId: r.openingId,
    number: r.number,
    candidateName: r.name,
    openingTitle: r.title,
    stageName: r.stage,
  }));
}
