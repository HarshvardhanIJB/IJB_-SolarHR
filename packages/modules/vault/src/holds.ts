import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  submitForApproval,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { lockForHold } from '@solarhr/core/documents';
import { getExit } from '@solarhr/module-offboarding';
import { getCaseView } from '@solarhr/module-onboarding';
import { and, desc, eq, inArray, isNull, sql } from '@solarhr/db/orm';
import {
  documents,
  documentTypes,
  exitCases,
  legalHolds,
  onboardingCases,
  people,
  users,
} from '@solarhr/db';
import { z } from 'zod';
import { HOLD_AUDIT, RELEASE_ENTITY } from './constants';
import { can, inScope, myPersonIds, need, orgToday, seatsOf, userOf } from './context';
import { mayOpen } from './sources';

/*
 * Legal holds. Placing one takes the named permission and a reason, and nobody places one on
 * themselves or on a case they are a party to. The person a hold is about never sees it, whatever
 * else they may do. Releasing one is asked for by one user and approved by another.
 */

export const HOLD_TARGETS = ['person', 'document', 'onboarding_case', 'exit_case'] as const;
export type HoldTarget = (typeof HOLD_TARGETS)[number];

export const holdInput = z.object({
  targetKind: z.enum(HOLD_TARGETS),
  targetId: z.uuid(),
  reason: z.string().trim().min(5).max(500),
});
export type HoldInput = z.infer<typeof holdInput>;

export const releaseInput = z.object({
  holdId: z.uuid(),
  reason: z.string().trim().min(5).max(500),
});

interface Target {
  personIds: string[];
  legalEntityId: string | null;
  label: string;
  /** Users besides the persons who are parties to the case. */
  partyUserIds: (string | null)[];
}

async function personName(s: ScopedSession, personId: string): Promise<string> {
  const [row] = await s.tx
    .select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId)));
  if (!row) throw new NotFoundError();
  return row.name;
}

async function entityOfPerson(s: ScopedSession, personId: string): Promise<string | null> {
  const seat = (await seatsOf(s, await orgToday(s), [personId])).get(personId);
  return seat?.legalEntityId ?? null;
}

async function resolveTarget(s: ScopedSession, kind: HoldTarget, id: string): Promise<Target> {
  const orgId = s.actor.orgId;
  if (kind === 'person') {
    return {
      label: await personName(s, id),
      personIds: [id],
      legalEntityId: await entityOfPerson(s, id),
      partyUserIds: [],
    };
  }
  if (kind === 'document') {
    // The label is the kind of document, never its title: hold lists are read by people who may
    // not open it. The title is added for those who may (see `titlesFor`).
    const [document] = await s.tx
      .select({ typeName: documentTypes.name, legalEntityId: documents.legalEntityId })
      .from(documents)
      .innerJoin(documentTypes, eq(documentTypes.id, documents.documentTypeId))
      .where(and(eq(documents.orgId, orgId), eq(documents.id, id)));
    if (!document) throw new NotFoundError();
    const about = await s.tx.execute<{ person_id: string }>(
      sql`select document_person_ids(${id}::uuid) as person_id`,
    );
    const personIds = about.rows.map((row) => row.person_id);
    const names: string[] = [];
    for (const personId of personIds) names.push(await personName(s, personId));
    return {
      label: names.length > 0 ? `${document.typeName} of ${names.join(', ')}` : document.typeName,
      personIds,
      legalEntityId: document.legalEntityId,
      partyUserIds: [],
    };
  }
  if (kind === 'onboarding_case') {
    const [row] = await s.tx
      .select({
        personId: onboardingCases.personId,
        legalEntityId: onboardingCases.legalEntityId,
        candidateUserId: onboardingCases.candidateUserId,
      })
      .from(onboardingCases)
      .where(and(eq(onboardingCases.orgId, orgId), eq(onboardingCases.id, id)));
    if (!row) throw new NotFoundError();
    return {
      label: `Joining case of ${await personName(s, row.personId)}`,
      personIds: [row.personId],
      legalEntityId: row.legalEntityId,
      partyUserIds: [row.candidateUserId],
    };
  }
  const [row] = await s.tx
    .select({
      personId: exitCases.personId,
      raisedBy: exitCases.raisedBy,
      personUserId: exitCases.personUserId,
    })
    .from(exitCases)
    .where(and(eq(exitCases.orgId, orgId), eq(exitCases.id, id)));
  if (!row) throw new NotFoundError();
  return {
    label: `Exit case of ${await personName(s, row.personId)}`,
    personIds: [row.personId],
    legalEntityId: await entityOfPerson(s, row.personId),
    partyUserIds: [row.personUserId, row.raisedBy],
  };
}

export async function placeHold(s: ScopedSession, raw: HoldInput): Promise<{ holdId: string }> {
  need(s, 'vault.hold.place');
  const me = userOf(s);
  const input = holdInput.parse(raw);
  // Before looking: no purge runs between this and the end of the transaction.
  await lockForHold(s);
  const target = await resolveTarget(s, input.targetKind, input.targetId);
  const mine = await myPersonIds(s);
  if (target.personIds.some((id) => mine.includes(id)) || target.partyUserIds.includes(me)) {
    throw new ValidationError('errors.vault.holdOnYourself');
  }
  if (input.targetKind === 'onboarding_case' || input.targetKind === 'exit_case') {
    if (!(await opensCase(s, input.targetKind, input.targetId))) throw new NotFoundError();
  }
  // Outside the placer's scope is "not found", like the record itself.
  if (!(await inScope(s, 'vault.hold.place', target))) throw new NotFoundError();
  const [row] = await s.tx
    .insert(legalHolds)
    .values({
      orgId: s.actor.orgId,
      targetKind: input.targetKind,
      targetId: input.targetId,
      personIds: target.personIds,
      partyUserIds: target.partyUserIds.filter((id): id is string => id !== null),
      legalEntityId: target.legalEntityId,
      label: target.label,
      reason: input.reason,
      placedBy: me,
    })
    .returning({ id: legalHolds.id });
  await s.audit({
    action: 'vault.hold.place',
    entityType: HOLD_AUDIT,
    entityId: row!.id,
    metadata: { targetKind: input.targetKind, targetId: input.targetId, reason: input.reason },
  });
  return { holdId: row!.id };
}

export interface HoldView {
  id: string;
  targetKind: HoldTarget;
  targetId: string;
  label: string;
  reason: string;
  legalEntityId: string | null;
  placedByName: string;
  placedAt: Date;
  releaseStatus: 'none' | 'pending';
  releaseReason: string | null;
  releaseApprovalId: string | null;
  releasedByName: string | null;
  releasedAt: Date | null;
}

const maySee = (s: ScopedSession) => can(s, 'vault.hold.place') || can(s, 'vault.hold.release');

type HoldRow = typeof legalHolds.$inferSelect;

async function reaches(s: ScopedSession, row: HoldRow): Promise<boolean> {
  return (
    (await inScope(s, 'vault.hold.place', row)) || (await inScope(s, 'vault.hold.release', row))
  );
}

/** Titles of held documents, only for those this viewer may open. */
async function titlesFor(s: ScopedSession, rows: readonly HoldRow[]): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  for (const row of rows) {
    if (row.targetKind !== 'document') continue;
    const [held] = await s.tx
      .select({ document: documents, type: documentTypes })
      .from(documents)
      .innerJoin(documentTypes, eq(documentTypes.id, documents.documentTypeId))
      .where(and(eq(documents.orgId, s.actor.orgId), eq(documents.id, row.targetId)));
    // A module's own rule asks about a person; with none, the org id matches no one.
    if (held && (await mayOpen(s, row.personIds[0] ?? s.actor.orgId, held))) {
      titles.set(row.id, held.document.title);
    }
  }
  return titles;
}

/** Holds, newest first; never one about the viewer. */
export async function listHolds(
  s: ScopedSession,
  options: { includeReleased?: boolean } = {},
): Promise<HoldView[]> {
  if (!maySee(s)) throw new AccessDeniedError();
  const mine = await myPersonIds(s);
  const rows = await s.tx
    .select()
    .from(legalHolds)
    .where(
      and(
        eq(legalHolds.orgId, s.actor.orgId),
        options.includeReleased ? undefined : isNull(legalHolds.releasedAt),
      ),
    )
    .orderBy(desc(legalHolds.placedAt), desc(legalHolds.id));
  const shown: HoldRow[] = [];
  for (const row of rows) {
    if (row.personIds.some((id) => mine.includes(id))) continue;
    if (await reaches(s, row)) shown.push(row);
  }
  const titles = await titlesFor(s, shown);
  const userIds = shown.flatMap((row) => [row.placedBy, row.releasedBy ?? row.placedBy]);
  const names = new Map(
    userIds.length === 0
      ? []
      : (
          await s.tx
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, [...new Set(userIds)])))
        ).map((row) => [row.id, row.name]),
  );
  return shown.map((row) => ({
    id: row.id,
    targetKind: row.targetKind as HoldTarget,
    targetId: row.targetId,
    label: titles.has(row.id) ? `${row.label}: ${titles.get(row.id)}` : row.label,
    reason: row.reason,
    legalEntityId: row.legalEntityId,
    placedByName: names.get(row.placedBy) ?? '',
    placedAt: row.placedAt,
    releaseStatus: row.releaseStatus as 'none' | 'pending',
    releaseReason: row.releaseReason,
    releaseApprovalId: row.releaseApprovalId,
    releasedByName: row.releasedBy ? (names.get(row.releasedBy) ?? '') : null,
    releasedAt: row.releasedAt,
  }));
}

async function lockHold(s: ScopedSession, holdId: string) {
  const [row] = await s.tx
    .select()
    .from(legalHolds)
    .where(and(eq(legalHolds.orgId, s.actor.orgId), eq(legalHolds.id, holdId)))
    .for('update');
  const mine = await myPersonIds(s);
  // The person a hold is about does not learn that it exists.
  if (!row || row.personIds.some((id) => mine.includes(id))) throw new NotFoundError();
  if (!(await reaches(s, row))) throw new NotFoundError();
  return row;
}

export async function requestHoldRelease(
  s: ScopedSession,
  raw: z.infer<typeof releaseInput>,
): Promise<{ approvalRequestId: string }> {
  need(s, 'vault.hold.place');
  const me = userOf(s);
  const input = releaseInput.parse(raw);
  const hold = await lockHold(s, input.holdId);
  if (!(await inScope(s, 'vault.hold.place', hold))) throw new NotFoundError();
  if (hold.partyUserIds.includes(me)) throw new ValidationError('errors.vault.partyToCase');
  if (hold.releasedAt) throw new ConflictError('errors.vault.holdReleased');
  if (hold.releaseStatus === 'pending') throw new ConflictError('errors.vault.releaseOpen');
  await s.tx
    .update(legalHolds)
    .set({
      releaseStatus: 'pending',
      releaseReason: input.reason,
      releaseRequestedBy: me,
      releaseRequestedAt: new Date(),
    })
    .where(eq(legalHolds.id, hold.id));
  await s.audit({
    action: 'vault.hold.release.request',
    entityType: HOLD_AUDIT,
    entityId: hold.id,
    metadata: { reason: input.reason },
  });
  const about = hold.personIds[0];
  const approval = await submitForApproval(s, {
    entityType: RELEASE_ENTITY,
    entityId: hold.id,
    makerId: me,
    title: 'Release of a legal hold',
    facts: {
      ...(about ? { subjectId: about } : {}),
      ...(hold.legalEntityId ? { legalEntityId: hold.legalEntityId } : {}),
    },
  });
  await s.tx
    .update(legalHolds)
    .set({ releaseApprovalId: approval.id })
    .where(eq(legalHolds.id, hold.id));
  return { approvalRequestId: approval.id };
}

/** The second user's approval releases the hold. They need the release permission. */
export async function approveHoldRelease(
  session: ScopedSession,
  trusted: ScopedSession,
  holdId: string,
  now: Date = new Date(),
): Promise<void> {
  need(session, 'vault.hold.release');
  const me = userOf(session);
  const hold = await lockHold(session, holdId);
  if (!(await inScope(session, 'vault.hold.release', hold))) throw new AccessDeniedError();
  if (hold.partyUserIds.includes(me)) throw new ValidationError('errors.vault.partyToCase');
  if (hold.releasedAt || hold.releaseStatus !== 'pending') {
    throw new ConflictError('errors.vault.alreadyDecided');
  }
  await trusted.tx
    .update(legalHolds)
    .set({ releasedBy: me, releasedAt: now, releaseStatus: 'none' })
    .where(eq(legalHolds.id, holdId));
  await trusted.audit({
    action: 'vault.hold.release',
    entityType: HOLD_AUDIT,
    entityId: holdId,
    metadata: { releasedBy: me, requestedBy: hold.releaseRequestedBy },
  });
}

/** Refused or withdrawn: the hold stands as before. */
export async function dropHoldRelease(trusted: ScopedSession, holdId: string): Promise<void> {
  await trusted.tx
    .update(legalHolds)
    .set({
      releaseStatus: 'none',
      releaseReason: null,
      releaseRequestedBy: null,
      releaseRequestedAt: null,
    })
    .where(
      and(
        eq(legalHolds.orgId, trusted.actor.orgId),
        eq(legalHolds.id, holdId),
        isNull(legalHolds.releasedAt),
      ),
    );
  await trusted.audit({
    action: 'vault.hold.release.refused',
    entityType: HOLD_AUDIT,
    entityId: holdId,
  });
}

export interface HoldableCase {
  kind: 'onboarding_case' | 'exit_case';
  id: string;
  openedOn: Date;
}

/**
 * Whether the caller can open this case on its own module's screen: an exit still unannounced, or
 * a case outside their scope, is not there.
 */
async function opensCase(
  s: ScopedSession,
  kind: HoldableCase['kind'],
  id: string,
): Promise<boolean> {
  try {
    if (kind === 'exit_case') await getExit(s, id);
    else await getCaseView(s, id);
    return true;
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof NotFoundError) return false;
    throw error;
  }
}

/** The joining and exit cases of one person that the caller could open, to place a hold on. */
export async function casesOfPerson(s: ScopedSession, personId: string): Promise<HoldableCase[]> {
  need(s, 'vault.hold.place');
  // Never one's own: what is being prepared about a person is not for them to see.
  if ((await myPersonIds(s)).includes(personId)) return [];
  const about = { personIds: [personId], legalEntityId: null };
  if (!(await inScope(s, 'vault.hold.place', about))) throw new NotFoundError();
  const joining = await s.tx
    .select({ id: onboardingCases.id, openedOn: onboardingCases.createdAt })
    .from(onboardingCases)
    .where(and(eq(onboardingCases.orgId, s.actor.orgId), eq(onboardingCases.personId, personId)));
  const exits = await s.tx
    .select({ id: exitCases.id, openedOn: exitCases.createdAt })
    .from(exitCases)
    .where(and(eq(exitCases.orgId, s.actor.orgId), eq(exitCases.personId, personId)));
  const found: HoldableCase[] = [
    ...joining.map((row) => ({ kind: 'onboarding_case' as const, ...row })),
    ...exits.map((row) => ({ kind: 'exit_case' as const, ...row })),
  ];
  const open: HoldableCase[] = [];
  for (const one of found) {
    if (await opensCase(s, one.kind, one.id)) open.push(one);
  }
  return open;
}
