import { and, desc, eq, inArray } from '@solarhr/db/orm';
import { joinings } from '@solarhr/db';
import { AccessDeniedError, NotFoundError, type ScopedSession } from '@solarhr/core';
import { delegated, requireCandidate, trustedSession, type JoiningRow } from './context';
import { personOfUser } from './lookup';

/*
 * The joiner's own way in. Before joining the joiner is a candidate who owns the onboarding case of
 * their application; afterwards they are an employee whose login is linked to their person record.
 * Either way they reach only their own joining, checked here under their own session; the data is
 * then read under a session that carries only the grants that reading needs.
 */

export interface JoinerAccess {
  /** The caller's own session. */
  s: ScopedSession;
  /** A system session on the same transaction, for reads the person's permissions do not cover. */
  t: ScopedSession;
  userId: string;
  personId: string;
  via: 'candidate' | 'employee';
  /** Null for an employee who joined before this module existed. */
  joining: JoiningRow | null;
}

export async function joinerAccess(s: ScopedSession): Promise<JoinerAccess> {
  const orgId = s.actor.orgId;
  const t = trustedSession(s);
  if (s.actor.userType === 'candidate') {
    const userId = requireCandidate(s.actor);
    const [joining] = await t.tx
      .select()
      .from(joinings)
      .where(
        and(
          eq(joinings.orgId, orgId),
          eq(joinings.candidateUserId, userId),
          inArray(joinings.status, ['preparing', 'joined']),
        ),
      )
      .orderBy(desc(joinings.createdAt))
      .limit(1);
    if (!joining) throw new NotFoundError();
    return { s, t, userId, personId: joining.personId, via: 'candidate', joining };
  }
  if (s.actor.userType !== 'staff' || !s.actor.userId || !s.actor.active)
    throw new AccessDeniedError();
  const userId = s.actor.userId;
  const personId = await personOfUser(t.tx, orgId, userId);
  if (!personId) throw new NotFoundError();
  const [joining] = await t.tx
    .select()
    .from(joinings)
    .where(
      and(
        eq(joinings.orgId, orgId),
        eq(joinings.personId, personId),
        eq(joinings.status, 'joined'),
      ),
    )
    .limit(1);
  return { s, t, userId, personId, via: 'employee', joining: joining ?? null };
}

/** The grants a joiner's own reads and signatures need, added after `joinerAccess` verified who they are. */
export const SIGNING_GRANTS = [
  'documents.document.read',
  'documents.document.upload',
  'documents.sensitive.read',
  'esign.request.create',
  'esign.request.read',
];

export const withSigningGrants = (s: ScopedSession) => delegated(s, SIGNING_GRANTS);
