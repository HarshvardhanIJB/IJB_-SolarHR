import { and, desc, eq, or } from '@solarhr/db/orm';
import { performanceFeedback, people } from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ValidationError,
  hasPermission,
  notify,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT, FEEDBACK_KINDS, type FeedbackKind } from './constants';
import { inScope, ownPersonOrNull, personNames } from './context';
import { performanceEvents } from './events';
import { performancePermissions as p } from './permissions';

/*
 * Continuous feedback. A person gives feedback to a colleague; the colleague reads it, the giver
 * reads what they gave, and the colleague's manager reads it only when the giver shared it with
 * them. Nobody else does, HR included. Feedback is never edited or deleted.
 */

export interface FeedbackView {
  id: string;
  kind: FeedbackKind;
  body: string;
  fromPersonId: string;
  fromName: string;
  toPersonId: string;
  toName: string;
  shareWithManager: boolean;
  at: string;
  /** Why the viewer may read it: they got it, they gave it, or it was shared with their line. */
  via: 'received' | 'given' | 'shared';
}

export async function giveFeedback(
  s: ScopedSession,
  input: { toPersonId: string; kind: FeedbackKind; body: string; shareWithManager: boolean },
): Promise<FeedbackView> {
  if (!hasPermission(s.actor, p['performance.feedback.give'])) throw new AccessDeniedError();
  const own = await ownPersonOrNull(s);
  if (!own) throw new NotFoundError('errors.performance.noPerson');
  if (input.toPersonId === own.personId)
    throw new ValidationError('errors.performance.ownFeedback');
  if (!FEEDBACK_KINDS.includes(input.kind))
    throw new ValidationError('errors.performance.feedbackKind');
  const body = input.body.trim();
  if (body.length < 3 || body.length > 2000)
    throw new ValidationError('errors.performance.feedbackBody');
  const [to] = await s.tx
    .select({ id: people.id, userId: people.userId, name: people.fullName })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        eq(people.id, input.toPersonId),
        eq(people.active, true),
      ),
    );
  if (!to) throw new NotFoundError('errors.performance.personNotFound');
  const [row] = await s.tx
    .insert(performanceFeedback)
    .values({
      orgId: s.actor.orgId,
      fromPersonId: own.personId,
      toPersonId: input.toPersonId,
      kind: input.kind,
      body,
      shareWithManager: input.shareWithManager,
    })
    .returning();
  await s.audit({
    action: 'performance.feedback.give',
    entityType: AUDIT.feedback,
    entityId: row!.id,
    after: { to: input.toPersonId, kind: input.kind, shared: input.shareWithManager },
  });
  if (to.userId)
    await notify(s, {
      event: performanceEvents.feedbackReceived,
      recipients: [to.userId],
      vars: { person: own.fullName },
      link: { path: '/staff/performance/feedback' },
    });
  return {
    id: row!.id,
    kind: input.kind,
    body,
    fromPersonId: own.personId,
    fromName: own.fullName,
    toPersonId: to.id,
    toName: to.name,
    shareWithManager: input.shareWithManager,
    at: row!.createdAt.toISOString(),
    via: 'given',
  };
}

/** Feedback of or about one person, as far as the viewer may read it (own received and given; shared with their line). */
export async function feedbackAbout(s: ScopedSession, personId: string): Promise<FeedbackView[]> {
  const own = await ownPersonOrNull(s);
  if (!own) return [];
  const isSelf = own.personId === personId;
  const canRead = hasPermission(s.actor, p['performance.feedback.read']);
  const line = !isSelf && canRead && (await inScope(s, personId, p['performance.feedback.read']));
  if (isSelf && !canRead) return [];
  if (!isSelf && !line && !hasPermission(s.actor, p['performance.feedback.give'])) return [];
  const rows = await s.tx
    .select()
    .from(performanceFeedback)
    .where(
      and(
        eq(performanceFeedback.orgId, s.actor.orgId),
        isSelf
          ? eq(performanceFeedback.toPersonId, personId)
          : and(
              eq(performanceFeedback.toPersonId, personId),
              or(
                eq(performanceFeedback.fromPersonId, own.personId),
                line ? eq(performanceFeedback.shareWithManager, true) : undefined,
              ),
            ),
      ),
    )
    .orderBy(desc(performanceFeedback.createdAt));
  const names = await personNames(
    s,
    rows.flatMap((r) => [r.fromPersonId, r.toPersonId]),
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind as FeedbackKind,
    body: r.body,
    fromPersonId: r.fromPersonId,
    fromName: names.get(r.fromPersonId) ?? '',
    toPersonId: r.toPersonId,
    toName: names.get(r.toPersonId) ?? '',
    shareWithManager: r.shareWithManager,
    at: r.createdAt.toISOString(),
    via: isSelf ? 'received' : r.fromPersonId === own.personId ? 'given' : 'shared',
  }));
}

/** The viewer's own feedback: received and given, newest first. */
export async function myFeedback(
  s: ScopedSession,
): Promise<{ received: FeedbackView[]; given: FeedbackView[] }> {
  const own = await ownPersonOrNull(s);
  if (!own) return { received: [], given: [] };
  const rows = await s.tx
    .select()
    .from(performanceFeedback)
    .where(
      and(
        eq(performanceFeedback.orgId, s.actor.orgId),
        or(
          eq(performanceFeedback.toPersonId, own.personId),
          eq(performanceFeedback.fromPersonId, own.personId),
        ),
      ),
    )
    .orderBy(desc(performanceFeedback.createdAt));
  const canRead = hasPermission(s.actor, p['performance.feedback.read']);
  const names = await personNames(
    s,
    rows.flatMap((r) => [r.fromPersonId, r.toPersonId]),
  );
  const view = (r: (typeof rows)[number], via: FeedbackView['via']): FeedbackView => ({
    id: r.id,
    kind: r.kind as FeedbackKind,
    body: r.body,
    fromPersonId: r.fromPersonId,
    fromName: names.get(r.fromPersonId) ?? '',
    toPersonId: r.toPersonId,
    toName: names.get(r.toPersonId) ?? '',
    shareWithManager: r.shareWithManager,
    at: r.createdAt.toISOString(),
    via,
  });
  return {
    received: canRead
      ? rows.filter((r) => r.toPersonId === own.personId).map((r) => view(r, 'received'))
      : [],
    given: rows.filter((r) => r.fromPersonId === own.personId).map((r) => view(r, 'given')),
  };
}
