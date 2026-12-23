import { and, asc, desc, eq, isNull, sql } from '@solarhr/db/orm';
import {
  committeeChanges,
  committeeMembers,
  committees,
  users,
  type CommitteeChangeRow,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  defineApprovalEntity,
  hasPermission,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { now as clockNow } from './clock';
import { AUDIT, COMMITTEE_CHANGE_ENTITY } from './constants';
import { actingUser, activeStaff, roleKeysOf, userNames } from './context';
import { EXTERNAL_ROLE_KEY, helpdeskPermissions as p } from './permissions';
import type { RosterMember } from './pure';

export type CommitteeKind = 'grievance' | 'posh';

export interface CommitteeView {
  id: string;
  kind: CommitteeKind;
  name: string;
  members: RosterMember[];
}

export async function committeeOf(
  s: ScopedSession,
  kind: CommitteeKind,
): Promise<{ id: string; kind: CommitteeKind; name: string }> {
  const [row] = await s.tx
    .select()
    .from(committees)
    .where(and(eq(committees.orgId, s.actor.orgId), eq(committees.kind, kind)));
  if (!row) throw new ConflictError('errors.confidential.noCommittee');
  return { id: row.id, kind: row.kind as CommitteeKind, name: row.name };
}

export async function currentMembers(
  s: ScopedSession,
  committeeId: string,
): Promise<RosterMember[]> {
  const rows = await s.tx
    .select()
    .from(committeeMembers)
    .where(
      and(
        eq(committeeMembers.orgId, s.actor.orgId),
        eq(committeeMembers.committeeId, committeeId),
        isNull(committeeMembers.leftAt),
      ),
    )
    .orderBy(asc(committeeMembers.joinedAt));
  const names = await userNames(
    s,
    rows.map((r) => r.userId),
  );
  return rows.map((r) => ({
    userId: r.userId,
    name: names.get(r.userId) ?? '',
    role: r.role as RosterMember['role'],
    joinedAt: r.joinedAt.toISOString(),
  }));
}

/** Both committees and who sits on them now: what anyone who may raise a matter may see. */
export async function listCommittees(s: ScopedSession): Promise<CommitteeView[]> {
  const rows = await s.tx
    .select()
    .from(committees)
    .where(eq(committees.orgId, s.actor.orgId))
    .orderBy(asc(committees.kind));
  const out: CommitteeView[] = [];
  for (const row of rows) {
    out.push({
      id: row.id,
      kind: row.kind as CommitteeKind,
      name: row.name,
      members: await currentMembers(s, row.id),
    });
  }
  return out;
}

/* ── Changes to who sits on a committee: one user proposes, another approves ─────────────────── */

/** Would taking this member off leave an open matter with nobody who can read it? */
async function wouldOrphan(
  s: ScopedSession,
  committeeId: string,
  userId: string,
): Promise<boolean> {
  const result = await s.tx.execute<{ o: boolean }>(
    sql`select conf_would_orphan(${committeeId}::uuid, ${userId}::uuid) as o`,
  );
  return result.rows[0]?.o === true;
}

export interface ChangeInput {
  committee: CommitteeKind;
  change: 'add' | 'remove';
  userId: string;
  memberRole?: 'presiding' | 'member' | 'external' | undefined;
  reason: string;
}

export async function proposeChange(s: ScopedSession, input: ChangeInput): Promise<string> {
  const me = actingUser(s);
  if (!hasPermission(s.actor, p['confidential.committee.manage'])) throw new AccessDeniedError();
  if (input.userId === me) throw new ValidationError('errors.committee.notYourself');
  const reason = input.reason.trim();
  if (reason.length < 5) throw new ValidationError('errors.committee.reasonNeeded');
  const committee = await committeeOf(s, input.committee);
  const subject = await activeStaff(s, [input.userId]);
  if (!subject.has(input.userId)) throw new NotFoundError('errors.committee.noSuchUser');
  const members = await currentMembers(s, committee.id);
  const memberRole = input.memberRole ?? 'member';
  const current = members.find((m) => m.userId === input.userId);
  if (input.change === 'add') {
    if (current) throw new ConflictError('errors.committee.alreadyMember');
    if (memberRole === 'presiding' && members.some((m) => m.role === 'presiding')) {
      throw new ConflictError('errors.committee.presidingTaken');
    }
    const keys = await roleKeysOf(s, input.userId);
    const onlyExternal = keys.length > 0 && keys.every((k) => k === EXTERNAL_ROLE_KEY);
    // An external member's login holds the committee's permission and nothing else.
    if (memberRole === 'external' && !onlyExternal) {
      throw new ValidationError('errors.committee.externalNeedsOwnLogin');
    }
    if (memberRole !== 'external' && keys.includes(EXTERNAL_ROLE_KEY)) {
      throw new ValidationError('errors.committee.externalOnly');
    }
  } else if (!current) {
    throw new NotFoundError('errors.committee.notAMember');
  } else if (await wouldOrphan(s, committee.id, input.userId)) {
    throw new ConflictError('errors.committee.lastReader');
  }
  const [pending] = await s.tx
    .select({ id: committeeChanges.id })
    .from(committeeChanges)
    .where(
      and(
        eq(committeeChanges.orgId, s.actor.orgId),
        eq(committeeChanges.committeeId, committee.id),
        eq(committeeChanges.userId, input.userId),
        eq(committeeChanges.status, 'pending'),
      ),
    );
  if (pending) throw new ConflictError('errors.committee.changePending');

  const [row] = await s.tx
    .insert(committeeChanges)
    .values({
      orgId: s.actor.orgId,
      committeeId: committee.id,
      kind: input.change,
      userId: input.userId,
      memberRole: input.change === 'add' ? memberRole : (current?.role ?? 'member'),
      reason,
      proposedBy: me,
    })
    .returning({ id: committeeChanges.id });
  const changeId = row!.id;
  await submitForApproval(s, {
    entityType: COMMITTEE_CHANGE_ENTITY,
    entityId: changeId,
    makerId: me,
    title: `${input.change === 'add' ? 'Add a member to' : 'Remove a member from'} the ${committee.name}`,
    facts: { subjectId: input.userId },
  });
  await s.audit({
    action: `committee.${input.change}.propose`,
    entityType: AUDIT.committee,
    entityId: changeId,
    after: { committee: input.committee, userId: input.userId, role: memberRole },
  });
  return changeId;
}

export interface ChangeView {
  id: string;
  committee: CommitteeKind;
  change: 'add' | 'remove';
  userName: string;
  memberRole: string;
  reason: string;
  status: string;
  proposedByName: string;
  decidedByName: string | null;
  createdAt: string;
}

export async function listChanges(s: ScopedSession): Promise<ChangeView[]> {
  if (!hasPermission(s.actor, p['confidential.committee.manage'])) throw new AccessDeniedError();
  const rows = await s.tx
    .select({ change: committeeChanges, kind: committees.kind })
    .from(committeeChanges)
    .innerJoin(committees, eq(committees.id, committeeChanges.committeeId))
    .where(eq(committeeChanges.orgId, s.actor.orgId))
    .orderBy(desc(committeeChanges.createdAt))
    .limit(100);
  const names = await userNames(
    s,
    rows.flatMap((r) => [r.change.userId, r.change.proposedBy, r.change.decidedBy]),
  );
  return rows.map(({ change, kind }) => ({
    id: change.id,
    committee: kind as CommitteeKind,
    change: change.kind as 'add' | 'remove',
    userName: names.get(change.userId) ?? '',
    memberRole: change.memberRole,
    reason: change.reason,
    status: change.status,
    proposedByName: names.get(change.proposedBy) ?? '',
    decidedByName: change.decidedBy ? (names.get(change.decidedBy) ?? '') : null,
    createdAt: change.createdAt.toISOString(),
  }));
}

/** Logins that could be proposed: active staff, by name (the committee's reason to know them is the proposer's). */
export async function searchStaffLogins(
  s: ScopedSession,
  query: string,
): Promise<{ userId: string; name: string }[]> {
  if (!hasPermission(s.actor, p['confidential.committee.manage'])) throw new AccessDeniedError();
  const q = query.trim();
  if (q.length < 2) return [];
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        eq(users.orgId, s.actor.orgId),
        eq(users.status, 'active'),
        eq(users.userType, 'staff'),
        sql`${users.name} ilike ${'%' + q.replace(/[%_\\]/g, '\\$&') + '%'}`,
      ),
    )
    .orderBy(asc(users.name))
    .limit(20);
  return rows.map((r) => ({ userId: r.id, name: r.name }));
}

/** People a person may name in a matter: active staff by name, three letters or more, ten at most. */
export async function searchStaffForNaming(
  s: ScopedSession,
  query: string,
): Promise<{ userId: string; name: string }[]> {
  const me = actingUser(s);
  if (!hasPermission(s.actor, p['confidential.case.raise'])) throw new AccessDeniedError();
  const q = query.trim();
  if (q.length < 3) return [];
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        eq(users.orgId, s.actor.orgId),
        eq(users.status, 'active'),
        eq(users.userType, 'staff'),
        sql`${users.name} ilike ${'%' + q.replace(/[%_\\]/g, '\\$&') + '%'}`,
      ),
    )
    .orderBy(asc(users.name))
    .limit(10);
  return rows.filter((r) => r.id !== me).map((r) => ({ userId: r.id, name: r.name }));
}

type OutcomeInput = Parameters<
  NonNullable<Parameters<typeof defineApprovalEntity>[0]['onApproved']>
>[0];

async function decide(
  context: OutcomeInput,
  status: 'approved' | 'rejected' | 'withdrawn',
): Promise<void> {
  const s = context.session;
  const [change] = await s.tx
    .select()
    .from(committeeChanges)
    .where(
      and(
        eq(committeeChanges.orgId, s.actor.orgId),
        eq(committeeChanges.id, context.request.entityId),
      ),
    )
    .for('update');
  if (!change || change.status !== 'pending')
    throw new ConflictError('errors.committee.changeDecided');
  const decider = s.actor.userId;
  if (
    status === 'approved' &&
    (!decider || decider === change.userId || decider === change.proposedBy)
  ) {
    throw new AccessDeniedError('errors.committee.secondUser');
  }
  if (status === 'approved' && change.kind === 'remove') {
    if (await wouldOrphan(s, change.committeeId, change.userId)) {
      throw new ConflictError('errors.committee.lastReader');
    }
  }
  const stamp = clockNow();
  await s.tx
    .update(committeeChanges)
    .set({
      status,
      decidedBy: status === 'withdrawn' ? null : decider,
      decidedAt: sql`now()`,
    })
    .where(eq(committeeChanges.id, change.id));
  if (status === 'approved') await applyChange(s, change);
  await s.audit({
    action: `committee.${change.kind}.${status}`,
    entityType: AUDIT.committee,
    entityId: change.id,
    after: { userId: change.userId, role: change.memberRole, at: stamp.toISOString() },
  });
}

async function applyChange(s: ScopedSession, change: CommitteeChangeRow): Promise<void> {
  if (change.kind === 'add') {
    await s.tx.insert(committeeMembers).values({
      orgId: change.orgId,
      committeeId: change.committeeId,
      userId: change.userId,
      role: change.memberRole,
      changeId: change.id,
    });
    return;
  }
  await s.tx
    .update(committeeMembers)
    .set({ leftAt: sql`now()` })
    .where(
      and(
        eq(committeeMembers.orgId, change.orgId),
        eq(committeeMembers.committeeId, change.committeeId),
        eq(committeeMembers.userId, change.userId),
        isNull(committeeMembers.leftAt),
      ),
    );
}

/** Declares the approval entity of a committee change (idempotent; runs when the package is imported). */
export function registerCommitteeApproval(): void {
  defineApprovalEntity({
    entityType: COMMITTEE_CHANGE_ENTITY,
    subject: 'person',
    // The person added or removed does not see the request before it is decided.
    hiddenFromSubject: true,
    onApproved: (c: OutcomeInput) => decide(c, 'approved'),
    onRejected: (c: OutcomeInput) => decide(c, 'rejected'),
    onSentBack: (c: OutcomeInput) => decide(c, 'rejected'),
    onWithdrawn: (c: OutcomeInput) => decide(c, 'withdrawn'),
  });
}
