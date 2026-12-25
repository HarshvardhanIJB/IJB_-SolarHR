import { and, asc, eq, gte, inArray, isNotNull, lt, sql } from '@solarhr/db/orm';
import {
  learningAssessments,
  learningAssignments,
  learningFeedback,
  learningNominations,
  learningSessions,
  learningTrainings,
  people,
  type SESSION_MODES,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  businessDate,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT, PATHS } from './constants';
import {
  audit,
  inScope,
  orgTimezone,
  orgToday,
  ownPerson,
  ownPersonOrNull,
  peopleInScope,
  personNames,
  requirePermission,
  send,
  requireOrgWide,
  holdsOrgWide,
} from './context';
import { findTraining } from './catalogue';
import {
  completeAssignment,
  lockAssignments,
  reopenCompletion,
  uncountedAttendance,
} from './assignments';
import { learningEvents } from './events';
import { learningPermissions as p } from './permissions';
import { now as clockNow } from './clock';
import { instantInZone } from './pure';

export type SessionMode = (typeof SESSION_MODES)[number];
type SessionRow = typeof learningSessions.$inferSelect;
type NominationRow = typeof learningNominations.$inferSelect;

export interface SessionSummary {
  id: string;
  trainingId: string;
  trainingName: string;
  mode: SessionMode;
  /** Organisation date and wall-clock times. */
  date: string;
  startTime: string;
  endTime: string;
  trainer: string;
  place: string;
  link: string;
  seats: number;
  taken: number;
  status: 'scheduled' | 'completed' | 'cancelled';
  started: boolean;
  /** The viewer's own booking, when they have one. */
  myBooking: { attendance: 'attended' | 'absent' | null; feedbackGiven: boolean } | null;
  iAmTrainer: boolean;
}

export function wallClock(instant: Date, timezone: string): { date: string; time: string } {
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).format(instant);
  return { date: businessDate(timezone, instant), time };
}

async function summaries(s: ScopedSession, rows: SessionRow[]): Promise<SessionSummary[]> {
  if (rows.length === 0) return [];
  const timezone = await orgTimezone(s);
  const ids = rows.map((r) => r.id);
  const trainings = await s.tx
    .select({ id: learningTrainings.id, name: learningTrainings.name })
    .from(learningTrainings)
    .where(eq(learningTrainings.orgId, s.actor.orgId));
  const bookings = await s.tx
    .select()
    .from(learningNominations)
    .where(
      and(
        eq(learningNominations.orgId, s.actor.orgId),
        inArray(learningNominations.sessionId, ids),
        eq(learningNominations.status, 'nominated'),
      ),
    );
  const own = await ownPersonOrNull(s);
  const mineFeedback = own
    ? await s.tx
        .select({ sessionId: learningFeedback.sessionId })
        .from(learningFeedback)
        .where(
          and(
            eq(learningFeedback.orgId, s.actor.orgId),
            eq(learningFeedback.personId, own.personId),
          ),
        )
    : [];
  const given = new Set(mineFeedback.map((f) => f.sessionId));
  const names = await personNames(
    s,
    rows.map((r) => r.trainerPersonId),
  );
  const trainingName = new Map(trainings.map((t) => [t.id, t.name]));
  const now = clockNow();
  return rows.map((row) => {
    const start = wallClock(row.startsAt, timezone);
    const mine = bookings.find((b) => b.sessionId === row.id && b.personId === own?.personId);
    return {
      id: row.id,
      trainingId: row.trainingId,
      trainingName: trainingName.get(row.trainingId) ?? '',
      mode: row.mode as SessionMode,
      date: start.date,
      startTime: start.time,
      endTime: wallClock(row.endsAt, timezone).time,
      trainer: (row.trainerPersonId && names.get(row.trainerPersonId)) || row.trainerName,
      place: row.place,
      link: row.link,
      seats: row.seats,
      taken: bookings.filter((b) => b.sessionId === row.id).length,
      status: row.status as SessionSummary['status'],
      started: row.startsAt <= now,
      myBooking: mine
        ? {
            attendance: mine.attendance as 'attended' | 'absent' | null,
            feedbackGiven: given.has(row.id),
          }
        : null,
      iAmTrainer: own !== null && row.trainerPersonId === own.personId,
    };
  });
}

export interface CalendarInput {
  /** First and last organisation dates to show. */
  from: string;
  to: string;
  trainingId?: string | undefined;
}

/** The training calendar: what everyone may see of the sessions (no list of who else is booked). */
export async function listSessions(
  s: ScopedSession,
  input: CalendarInput,
): Promise<SessionSummary[]> {
  requirePermission(s, p['learning.self.use']);
  const timezone = await orgTimezone(s);
  const from = instantInZone(`${input.from}T00:00`, timezone);
  const to = instantInZone(`${input.to}T23:59`, timezone);
  const rows = await s.tx
    .select()
    .from(learningSessions)
    .where(
      and(
        eq(learningSessions.orgId, s.actor.orgId),
        gte(learningSessions.startsAt, from),
        lt(learningSessions.startsAt, to),
        ...(input.trainingId ? [eq(learningSessions.trainingId, input.trainingId)] : []),
      ),
    )
    .orderBy(asc(learningSessions.startsAt));
  return summaries(s, rows);
}

async function findSession(s: ScopedSession, id: string, lock = false): Promise<SessionRow> {
  const query = s.tx
    .select()
    .from(learningSessions)
    .where(and(eq(learningSessions.orgId, s.actor.orgId), eq(learningSessions.id, id)));
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw new NotFoundError();
  return row;
}

export interface RosterRow {
  personId: string;
  personName: string;
  attendance: 'attended' | 'absent' | null;
  canWithdraw: boolean;
  /** Attended, but their assignment was made after this session: it has not counted. */
  notCounted: { assignmentId: string; canCredit: boolean } | null;
}

export interface SessionDetail {
  session: SessionSummary;
  /** Everyone for the trainer and session desk; a manager's own people; otherwise only oneself. */
  roster: RosterRow[];
  canMark: boolean;
  canEdit: boolean;
  /** Not once attendance is marked: the session was held. */
  canCancel: boolean;
  /** People the viewer may still book, oneself first. */
  bookable: { personId: string; name: string }[];
  /** Ratings for the trainer and the session desk (no names). */
  feedback: { count: number; averageTenths: number; comments: string[] } | null;
  trainerPersonId: string | null;
  startsLocal: string;
  endsLocal: string;
}

export async function getSession(s: ScopedSession, id: string): Promise<SessionDetail> {
  requirePermission(s, p['learning.self.use']);
  const row = await findSession(s, id);
  const [session] = await summaries(s, [row]);
  const own = await ownPersonOrNull(s);
  const desk = holdsOrgWide(s, p['learning.session.manage']);
  const trainer = session!.iAmTrainer;
  const reach = await peopleInScope(s, p['learning.assignment.manage']);
  const booked = await s.tx
    .select()
    .from(learningNominations)
    .where(
      and(
        eq(learningNominations.orgId, s.actor.orgId),
        eq(learningNominations.sessionId, id),
        eq(learningNominations.status, 'nominated'),
      ),
    );
  const names = await personNames(
    s,
    booked.map((b) => b.personId),
  );
  const open = row.status === 'scheduled' && !session!.started;
  const uncounted = new Map<string, string>();
  const came = booked.filter((b) => b.attendance === 'attended').map((b) => b.personId);
  if (came.length > 0) {
    const credits = await uncountedAttendance(s, came);
    const owners = await s.tx
      .select({ id: learningAssignments.id, personId: learningAssignments.personId })
      .from(learningAssignments)
      .where(
        and(
          eq(learningAssignments.orgId, s.actor.orgId),
          inArray(learningAssignments.id, [...credits.keys()]),
        ),
      );
    for (const o of owners) {
      if (credits.get(o.id)!.sessionId === id) uncounted.set(o.personId, o.id);
    }
  }
  const roster = booked
    .filter((b) => desk || trainer || b.personId === own?.personId || reach.has(b.personId))
    .map((b) => ({
      personId: b.personId,
      personName: names.get(b.personId) ?? '',
      attendance: b.attendance as RosterRow['attendance'],
      canWithdraw: open && (b.personId === own?.personId || reach.has(b.personId)),
      notCounted: uncounted.has(b.personId)
        ? {
            assignmentId: uncounted.get(b.personId)!,
            canCredit: desk && b.personId !== own?.personId,
          }
        : null,
    }))
    .sort((a, b) => a.personName.localeCompare(b.personName));

  const taken = new Set(booked.map((b) => b.personId));
  const bookable =
    open && session!.taken < row.seats
      ? [
          ...(own && !taken.has(own.personId)
            ? [{ personId: own.personId, name: own.fullName }]
            : []),
          ...[...reach]
            .filter(([personId]) => personId !== own?.personId && !taken.has(personId))
            .map(([personId, name]) => ({ personId, name }))
            .sort((a, b) => a.name.localeCompare(b.name)),
        ]
      : [];

  let feedback: SessionDetail['feedback'] = null;
  if (desk || trainer) {
    const rows = await s.tx
      .select({ rating: learningFeedback.rating, comment: learningFeedback.comment })
      .from(learningFeedback)
      .where(and(eq(learningFeedback.orgId, s.actor.orgId), eq(learningFeedback.sessionId, id)));
    feedback = {
      count: rows.length,
      averageTenths:
        rows.length === 0
          ? 0
          : Math.round((rows.reduce((sum, f) => sum + f.rating, 0) * 10) / rows.length),
      comments: rows.map((f) => f.comment).filter(Boolean),
    };
  }
  const timezone = await orgTimezone(s);
  const today = await orgToday(s);
  const start = wallClock(row.startsAt, timezone);
  const end = wallClock(row.endsAt, timezone);
  return {
    session: session!,
    roster,
    canMark: (desk || trainer) && row.status !== 'cancelled' && start.date <= today,
    canEdit: desk && row.status === 'scheduled',
    canCancel: desk && row.status === 'scheduled' && !booked.some((b) => b.attendance !== null),
    bookable,
    feedback,
    trainerPersonId: row.trainerPersonId,
    startsLocal: `${start.date}T${start.time}`,
    endsLocal: `${end.date}T${end.time}`,
  };
}

export interface SessionInput {
  id?: string | undefined;
  trainingId: string;
  mode: SessionMode;
  /** `YYYY-MM-DDTHH:mm` in the organisation's time zone. */
  startsLocal: string;
  endsLocal: string;
  trainerPersonId: string | null;
  trainerName: string;
  place: string;
  link: string;
  seats: number;
}

export async function saveSession(s: ScopedSession, input: SessionInput): Promise<{ id: string }> {
  requireOrgWide(s, p['learning.session.manage']);
  const training = await findTraining(s, input.trainingId);
  if (!training.active) throw new ValidationError('errors.learning.notInCatalogue');
  const timezone = await orgTimezone(s);
  const startsAt = instantInZone(input.startsLocal, timezone);
  const endsAt = instantInZone(input.endsLocal, timezone);
  if (!(endsAt > startsAt)) throw new ValidationError('errors.learning.badTimes');
  if (!Number.isInteger(input.seats) || input.seats < 1) {
    throw new ValidationError('errors.learning.badSeats');
  }
  const link = input.link.trim();
  if (link && !/^https:\/\//i.test(link)) throw new ValidationError('errors.learning.badLink');
  const trainerName = input.trainerName.trim();
  if (!input.trainerPersonId && !trainerName) {
    throw new ValidationError('errors.learning.trainerRequired');
  }
  if (input.mode === 'classroom' ? !input.place.trim() : !link) {
    throw new ValidationError('errors.learning.placeRequired');
  }
  if (input.trainerPersonId) {
    const [trainer] = await s.tx
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, input.trainerPersonId)));
    if (!trainer) throw new NotFoundError();
  }
  const values = {
    trainingId: input.trainingId,
    mode: input.mode,
    startsAt,
    endsAt,
    trainerPersonId: input.trainerPersonId,
    trainerName: input.trainerPersonId ? '' : trainerName,
    place: input.place.trim(),
    link,
    seats: input.seats,
  };
  let row: { id: string };
  if (input.id) {
    const before = await findSession(s, input.id, true);
    if (before.status !== 'scheduled') throw new ConflictError('errors.learning.sessionClosed');
    const [{ booked }] = (await s.tx
      .select({ booked: sql<number>`count(*)::int` })
      .from(learningNominations)
      .where(
        and(
          eq(learningNominations.sessionId, input.id),
          eq(learningNominations.status, 'nominated'),
        ),
      )) as [{ booked: number }];
    if (input.seats < booked) throw new ValidationError('errors.learning.seatsBelowBooked');
    await s.tx
      .update(learningSessions)
      .set({ ...values, updatedBy: s.actor.userId })
      .where(eq(learningSessions.id, input.id));
    row = { id: input.id };
  } else {
    const [made] = await s.tx
      .insert(learningSessions)
      .values({ orgId: s.actor.orgId, ...values, createdBy: s.actor.userId })
      .returning({ id: learningSessions.id });
    row = made!;
  }
  await audit(s, input.id ? 'update' : 'create', AUDIT.session, row.id, {
    trainingId: input.trainingId,
    startsAt: startsAt.toISOString(),
    seats: input.seats,
  });
  return row;
}

async function userIdsOf(s: ScopedSession, personIds: string[]): Promise<Map<string, string>> {
  if (personIds.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: people.id, userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, personIds)));
  return new Map(rows.flatMap((r) => (r.userId ? [[r.id, r.userId] as const] : [])));
}

async function attendanceMarked(s: ScopedSession, sessionId: string): Promise<boolean> {
  const rows = await s.tx
    .select({ id: learningNominations.id })
    .from(learningNominations)
    .where(
      and(eq(learningNominations.sessionId, sessionId), isNotNull(learningNominations.attendance)),
    )
    .limit(1);
  return rows.length > 0;
}

export async function cancelSession(s: ScopedSession, id: string): Promise<void> {
  requireOrgWide(s, p['learning.session.manage']);
  const row = await findSession(s, id, true);
  if (row.status !== 'scheduled') throw new ConflictError('errors.learning.sessionClosed');
  // A session somebody's attendance is marked on was held: it cannot be called off afterwards.
  if (await attendanceMarked(s, id)) throw new ConflictError('errors.learning.attendanceMarked');
  await s.tx
    .update(learningSessions)
    .set({ status: 'cancelled', updatedBy: s.actor.userId })
    .where(eq(learningSessions.id, id));
  await audit(s, 'cancel', AUDIT.session, id);
  const booked = await s.tx
    .select({ personId: learningNominations.personId })
    .from(learningNominations)
    .where(and(eq(learningNominations.sessionId, id), eq(learningNominations.status, 'nominated')));
  const users = await userIdsOf(
    s,
    booked.map((b) => b.personId),
  );
  const training = await findTraining(s, row.trainingId);
  if (users.size > 0) {
    await send(s, {
      event: learningEvents.sessionCancelled,
      recipients: [...users.values()],
      vars: { training: training.name, date: wallClock(row.startsAt, await orgTimezone(s)).date },
      link: { path: PATHS.mine },
    });
  }
}

/** Oneself, or somebody the viewer may assign training to. */
async function mayBook(s: ScopedSession, personId: string): Promise<void> {
  const own = await ownPersonOrNull(s);
  if (own?.personId === personId) {
    requirePermission(s, p['learning.self.use']);
    return;
  }
  if (!(await inScope(s, personId, p['learning.assignment.manage']))) throw new NotFoundError();
}

/** Books seats. The session row is locked, so two bookings cannot take the last seat. */
export async function nominate(
  s: ScopedSession,
  input: { sessionId: string; personIds: string[] },
): Promise<{ booked: number }> {
  requirePermission(s, p['learning.self.use']);
  const ids = [...new Set(input.personIds)];
  if (ids.length === 0) throw new ValidationError('errors.learning.nobodyChosen');
  for (const personId of ids) await mayBook(s, personId);
  const row = await findSession(s, input.sessionId, true);
  if (row.status !== 'scheduled' || row.startsAt <= clockNow()) {
    throw new ConflictError('errors.learning.sessionClosed');
  }
  const current = await s.tx
    .select()
    .from(learningNominations)
    .where(eq(learningNominations.sessionId, row.id));
  const active = new Set(current.filter((n) => n.status === 'nominated').map((n) => n.personId));
  const fresh = ids.filter((id) => !active.has(id));
  if (active.size + fresh.length > row.seats)
    throw new ConflictError('errors.learning.sessionFull');
  for (const personId of fresh) {
    await s.tx
      .insert(learningNominations)
      .values({
        orgId: s.actor.orgId,
        sessionId: row.id,
        personId,
        nominatedBy: s.actor.userId!,
      })
      .onConflictDoUpdate({
        target: [
          learningNominations.orgId,
          learningNominations.sessionId,
          learningNominations.personId,
        ],
        set: { status: 'nominated', nominatedBy: s.actor.userId! },
      });
    await audit(s, 'nominate', AUDIT.nomination, row.id, { personId });
  }
  const users = await userIdsOf(s, fresh);
  const recipients = [...users.values()].filter((userId) => userId !== s.actor.userId);
  if (recipients.length > 0) {
    const training = await findTraining(s, row.trainingId);
    await send(s, {
      event: learningEvents.nominated,
      recipients,
      vars: { training: training.name, date: wallClock(row.startsAt, await orgTimezone(s)).date },
      link: { path: PATHS.session(row.id) },
    });
  }
  return { booked: fresh.length };
}

export async function withdrawNomination(
  s: ScopedSession,
  input: { sessionId: string; personId: string },
): Promise<void> {
  requirePermission(s, p['learning.self.use']);
  await mayBook(s, input.personId);
  const row = await findSession(s, input.sessionId, true);
  if (row.status !== 'scheduled' || row.startsAt <= clockNow()) {
    throw new ConflictError('errors.learning.sessionClosed');
  }
  const [done] = await s.tx
    .update(learningNominations)
    .set({ status: 'withdrawn' })
    .where(
      and(
        eq(learningNominations.orgId, s.actor.orgId),
        eq(learningNominations.sessionId, row.id),
        eq(learningNominations.personId, input.personId),
        eq(learningNominations.status, 'nominated'),
      ),
    )
    .returning({ id: learningNominations.id });
  if (!done) throw new NotFoundError();
  await audit(s, 'withdraw', AUDIT.nomination, row.id, { personId: input.personId });
}

export interface Mark {
  personId: string;
  /** Null takes a mark off again: it was made against the wrong person or session. */
  attendance: 'attended' | 'absent' | null;
}

/**
 * The trainer (or the session desk) says who came. Attending completes the person's assignment of
 * the training, unless the training has an assessment: then the pass completes it. Correcting
 * "attended" to "absent", or taking the mark off, takes the completion back. Nobody marks their
 * own attendance.
 */
export async function markAttendance(
  s: ScopedSession,
  input: { sessionId: string; marks: Mark[] },
): Promise<void> {
  requirePermission(s, p['learning.self.use']);
  const row = await findSession(s, input.sessionId, true);
  const own = await ownPersonOrNull(s);
  const desk = holdsOrgWide(s, p['learning.session.manage']);
  const trainer = own !== null && row.trainerPersonId === own.personId;
  if (!desk && !trainer) throw new AccessDeniedError();
  if (row.status === 'cancelled') throw new ConflictError('errors.learning.sessionClosed');
  const timezone = await orgTimezone(s);
  const heldOn = wallClock(row.startsAt, timezone).date;
  if (heldOn > (await orgToday(s))) throw new ValidationError('errors.learning.notHeldYet');
  if (input.marks.some((m) => m.personId === own?.personId)) {
    throw new AccessDeniedError('errors.learning.ownAttendance');
  }
  const [assessment] = await s.tx
    .select({ id: learningAssessments.id })
    .from(learningAssessments)
    .where(
      and(
        eq(learningAssessments.orgId, s.actor.orgId),
        eq(learningAssessments.trainingId, row.trainingId),
        eq(learningAssessments.active, true),
      ),
    );
  const booked = await s.tx
    .select()
    .from(learningNominations)
    .where(
      and(eq(learningNominations.sessionId, row.id), eq(learningNominations.status, 'nominated')),
    );
  const byPerson = new Map<string, NominationRow>(booked.map((b) => [b.personId, b]));
  // The rows these marks may complete or open again, taken in the one order (see lockAssignments).
  if (input.marks.length > 0) {
    const rounds = await s.tx
      .select({ id: learningAssignments.id })
      .from(learningAssignments)
      .where(
        and(
          eq(learningAssignments.orgId, s.actor.orgId),
          eq(learningAssignments.trainingId, row.trainingId),
          inArray(
            learningAssignments.personId,
            input.marks.map((m) => m.personId),
          ),
        ),
      );
    await lockAssignments(
      s,
      rounds.map((r) => r.id),
    );
  }
  for (const mark of input.marks) {
    const nomination = byPerson.get(mark.personId);
    if (!nomination) throw new NotFoundError();
    if (nomination.attendance === mark.attendance) continue;
    await s.tx
      .update(learningNominations)
      .set({
        attendance: mark.attendance,
        markedBy: mark.attendance ? s.actor.userId : null,
        markedAt: mark.attendance ? clockNow() : null,
      })
      .where(eq(learningNominations.id, nomination.id));
    nomination.attendance = mark.attendance;
    await audit(s, 'attendance', AUDIT.nomination, row.id, {
      personId: mark.personId,
      attendance: mark.attendance ?? 'cleared',
    });
    if (mark.attendance === 'attended') {
      if (!assessment) {
        await completeAssignment(s, {
          personId: mark.personId,
          trainingId: row.trainingId,
          on: heldOn,
          kind: 'session',
          ref: row.id,
        });
      }
    } else {
      await reopenCompletion(s, { personId: mark.personId, ref: row.id });
    }
  }
  // Held once everyone booked is marked; open again when a mark is taken off.
  const all =
    booked.length > 0 && booked.every((b) => byPerson.get(b.personId)!.attendance !== null);
  const status = all ? 'completed' : 'scheduled';
  if (status !== row.status) {
    await s.tx.update(learningSessions).set({ status }).where(eq(learningSessions.id, row.id));
    await audit(s, all ? 'complete' : 'reopen', AUDIT.session, row.id);
  }
}

export async function giveFeedback(
  s: ScopedSession,
  input: { sessionId: string; rating: number; comment: string },
): Promise<void> {
  requirePermission(s, p['learning.self.use']);
  const own = await ownPerson(s);
  const [mine] = await s.tx
    .select()
    .from(learningNominations)
    .where(
      and(
        eq(learningNominations.orgId, s.actor.orgId),
        eq(learningNominations.sessionId, input.sessionId),
        eq(learningNominations.personId, own.personId),
      ),
    );
  if (mine?.attendance !== 'attended') throw new ConflictError('errors.learning.notAttended');
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
    throw new ValidationError('errors.learning.badRating');
  }
  const made = await s.tx
    .insert(learningFeedback)
    .values({
      orgId: s.actor.orgId,
      sessionId: input.sessionId,
      personId: own.personId,
      rating: input.rating,
      comment: input.comment.trim(),
    })
    .onConflictDoNothing()
    .returning({ id: learningFeedback.id });
  if (made.length === 0) throw new ConflictError('errors.learning.feedbackGiven');
}
