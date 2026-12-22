import { and, asc, desc, eq, inArray, or } from '@solarhr/db/orm';
import { performanceOneOnOneNotes, performanceOneOnOnes } from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ValidationError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT, NOTE_KINDS, type NoteKind } from './constants';
import { inScope, lineOfActor, orgToday, ownPersonOrNull, personNames } from './context';
import { performancePermissions as p } from './permissions';

/*
 * 1:1 notes. A meeting is between a manager and one person in their line. Each of the two may add
 * shared notes (both read them) and private notes (only the author reads them: not the other
 * person, not HR, not an administrator). Notes are never edited or deleted.
 */

export interface NoteView {
  id: string;
  kind: NoteKind;
  body: string;
  authorName: string;
  mine: boolean;
  at: string;
}

export interface OneOnOneView {
  id: string;
  managerPersonId: string;
  managerName: string;
  reportPersonId: string;
  reportName: string;
  heldOn: string;
  topic: string | null;
  notes: NoteView[];
}

const isDate = (v: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

/** The viewer's meetings (optionally with one person), notes filtered to what they may read. */
export async function listOneOnOnes(
  s: ScopedSession,
  input: { withPersonId?: string | undefined } = {},
): Promise<OneOnOneView[]> {
  if (!hasPermission(s.actor, p['performance.oneonone.manage'])) throw new AccessDeniedError();
  const own = await ownPersonOrNull(s);
  if (!own) return [];
  const meetings = await s.tx
    .select()
    .from(performanceOneOnOnes)
    .where(
      and(
        eq(performanceOneOnOnes.orgId, s.actor.orgId),
        or(
          and(
            eq(performanceOneOnOnes.managerPersonId, own.personId),
            input.withPersonId
              ? eq(performanceOneOnOnes.reportPersonId, input.withPersonId)
              : undefined,
          ),
          and(
            eq(performanceOneOnOnes.reportPersonId, own.personId),
            input.withPersonId
              ? eq(performanceOneOnOnes.managerPersonId, input.withPersonId)
              : undefined,
          ),
        ),
      ),
    )
    .orderBy(desc(performanceOneOnOnes.heldOn), desc(performanceOneOnOnes.createdAt));
  if (meetings.length === 0) return [];
  // Shared notes, and the viewer's own private ones: another person's private note is not even read.
  const notes = await s.tx
    .select()
    .from(performanceOneOnOneNotes)
    .where(
      and(
        inArray(
          performanceOneOnOneNotes.meetingId,
          meetings.map((m) => m.id),
        ),
        or(
          eq(performanceOneOnOneNotes.kind, 'shared'),
          eq(performanceOneOnOneNotes.authorUserId, s.actor.userId ?? ''),
        ),
      ),
    )
    .orderBy(asc(performanceOneOnOneNotes.createdAt));
  const names = await personNames(
    s,
    meetings.flatMap((m) => [m.managerPersonId, m.reportPersonId]),
  );
  return meetings.map((m) => ({
    id: m.id,
    managerPersonId: m.managerPersonId,
    managerName: names.get(m.managerPersonId) ?? '',
    reportPersonId: m.reportPersonId,
    reportName: names.get(m.reportPersonId) ?? '',
    heldOn: m.heldOn,
    topic: m.topic,
    notes: notes
      .filter((n) => n.meetingId === m.id)
      .map((n) => ({
        id: n.id,
        kind: n.kind as NoteKind,
        body: n.body,
        authorName: names.get(n.authorPersonId) ?? '',
        mine: n.authorUserId === s.actor.userId,
        at: n.createdAt.toISOString(),
      })),
  }));
}

/** A manager opens a 1:1 with a person in their line. */
export async function createOneOnOne(
  s: ScopedSession,
  input: { reportPersonId: string; heldOn?: string | undefined; topic?: string | null | undefined },
): Promise<OneOnOneView> {
  if (!hasPermission(s.actor, p['performance.oneonone.manage'])) throw new AccessDeniedError();
  const own = await ownPersonOrNull(s);
  if (!own) throw new NotFoundError('errors.performance.noPerson');
  if (input.reportPersonId === own.personId)
    throw new ValidationError('errors.performance.ownMeeting');
  if (
    !(await inScope(s, input.reportPersonId, p['performance.oneonone.manage'])) ||
    !(await lineOfActor(s)).has(input.reportPersonId)
  )
    throw new NotFoundError('errors.performance.personNotFound');
  const heldOn = input.heldOn ?? (await orgToday(s));
  if (!isDate(heldOn)) throw new ValidationError('errors.performance.goalDate');
  const topic = input.topic?.trim() || null;
  if (topic && topic.length > 200) throw new ValidationError('errors.performance.topicLength');
  const [row] = await s.tx
    .insert(performanceOneOnOnes)
    .values({
      orgId: s.actor.orgId,
      managerPersonId: own.personId,
      reportPersonId: input.reportPersonId,
      heldOn,
      topic,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'performance.one_on_one.create',
    entityType: AUDIT.oneOnOne,
    entityId: row!.id,
    after: { report: input.reportPersonId, heldOn },
  });
  const [view] = (await listOneOnOnes(s, { withPersonId: input.reportPersonId })).filter(
    (m) => m.id === row!.id,
  );
  return view!;
}

/** Adds a note to a meeting the viewer is in. */
export async function addNote(
  s: ScopedSession,
  meetingId: string,
  kind: NoteKind,
  body: string,
): Promise<NoteView> {
  if (!hasPermission(s.actor, p['performance.oneonone.manage'])) throw new AccessDeniedError();
  if (!NOTE_KINDS.includes(kind)) throw new ValidationError('errors.performance.noteKind');
  const text = body.trim();
  if (text.length < 1 || text.length > 4000)
    throw new ValidationError('errors.performance.noteBody');
  const own = await ownPersonOrNull(s);
  if (!own) throw new NotFoundError('errors.performance.noPerson');
  const [meeting] = await s.tx
    .select()
    .from(performanceOneOnOnes)
    .where(
      and(eq(performanceOneOnOnes.orgId, s.actor.orgId), eq(performanceOneOnOnes.id, meetingId)),
    );
  if (
    !meeting ||
    (meeting.managerPersonId !== own.personId && meeting.reportPersonId !== own.personId)
  )
    throw new NotFoundError('errors.performance.meetingNotFound');
  const [row] = await s.tx
    .insert(performanceOneOnOneNotes)
    .values({
      orgId: s.actor.orgId,
      meetingId,
      authorUserId: s.actor.userId!,
      authorPersonId: own.personId,
      kind,
      body: text,
    })
    .returning();
  // The audit entry says that a note was added, never what it says.
  await s.audit({
    action: 'performance.one_on_one.note',
    entityType: AUDIT.oneOnOne,
    entityId: meetingId,
    after: { kind },
  });
  return {
    id: row!.id,
    kind,
    body: text,
    authorName: own.fullName,
    mine: true,
    at: row!.createdAt.toISOString(),
  };
}
