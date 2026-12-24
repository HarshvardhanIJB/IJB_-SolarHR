import { and, eq, ilike, inArray } from '@solarhr/db/orm';
import { approvalRequestSteps, people, users } from '@solarhr/db';
import {
  listInbox,
  listMyDelegations,
  listMyRequests,
  type DelegationRow,
  type ScopedSession,
} from '@solarhr/core';
import {
  colleaguesAmong,
  isColleague,
  listDirectory,
  today as businessToday,
} from '@solarhr/module-people';
import { closedByHr } from './closed-by-hr';
import { dateIn, daysBetween, orgDay } from './context';
import { rowSummaries, type RowSummary } from './facts';

/*
 * The approvals inbox (ESS-04): the engine's own reads (inbox, my requests, delegations) with the
 * names the screen needs added in one extra query each. Deciding goes through the engine's own
 * procedures; nothing here writes.
 */

async function namesOfUsers(
  s: ScopedSession,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, wanted)));
  return new Map(rows.map((row) => [row.id, row.name]));
}

export interface InboxRow {
  assignmentId: string;
  requestId: string;
  entityType: string;
  entityId: string;
  title: string;
  stepOrder: number;
  stepName: string;
  /** The step's SLA time, if the workflow sets one, and whether it has passed. */
  slaDueAt: string | null;
  overdue: boolean;
  submittedAt: string;
  /** The organisation's date it was submitted, and the whole days it has waited since. */
  submittedOn: string;
  waitingDays: number;
  makerName: string | null;
  /** Set when the item is in this inbox because someone delegated it. */
  delegatedBy: string | null;
  /** One line of fact for the kinds that can be approved together (null for the others). */
  summary: RowSummary | null;
}

export async function inboxView(
  s: ScopedSession,
  filter: { entityType?: string | undefined; limit?: number | undefined; now?: Date } = {},
): Promise<{ today: string; rows: InboxRow[] }> {
  const day = await orgDay(s, filter.now);
  const assigned = await listInbox(s, {
    entityType: filter.entityType,
    limit: filter.limit ?? 200,
    at: day.now,
  }); // One row per request: when it reaches a person both ways (their own and by delegation) it is shown once, marked as delegated.
  const items = [
    ...new Map(
      [...assigned]
        .sort((x, y) => Number(x.onBehalfOfId !== null) - Number(y.onBehalfOfId !== null))
        .map((item) => [item.requestId, item]),
    ).values(),
  ].sort((x, y) => x.submittedAt.getTime() - y.submittedAt.getTime());

  const names = await namesOfUsers(
    s,
    items.flatMap((i) => [i.makerId, i.onBehalfOfId]),
  );
  const summaries = await rowSummaries(s, items);
  return {
    today: day.today,
    rows: items.map((item) => ({
      assignmentId: item.assignmentId,
      requestId: item.requestId,
      entityType: item.entityType,
      entityId: item.entityId,
      title: item.title,
      stepOrder: item.stepOrder,
      stepName: item.stepName,
      slaDueAt: item.slaDueAt?.toISOString() ?? null,
      overdue: item.slaDueAt ? item.slaDueAt.getTime() < day.now.getTime() : false,
      submittedAt: item.submittedAt.toISOString(),
      submittedOn: dateIn(day.timeZone, item.submittedAt),
      waitingDays: Math.max(0, daysBetween(dateIn(day.timeZone, item.submittedAt), day.today)),
      makerName: names.get(item.makerId) ?? null,
      delegatedBy: item.onBehalfOfId ? (names.get(item.onBehalfOfId) ?? null) : null,
      summary: summaries.get(item.requestId) ?? null,
    })),
  };
}

export interface MineRow {
  id: string;
  entityType: string;
  entityId: string;
  title: string;
  status: string;
  submittedAt: string;
  submittedOn: string;
  waitingDays: number;
  /** The step a pending request waits on, in the workflow's own words. */
  stepName: string | null;
  canWithdraw: boolean;
  /** Staff closed it by hand: it reads "Closed by HR", not "Taken back". */
  closedByHr: boolean;
}

/** Requests the person made, newest first, each with the step a pending one waits on. */
export async function mineView(
  s: ScopedSession,
  filter: {
    status?: 'pending' | 'approved' | 'rejected' | 'sent_back' | 'withdrawn' | undefined;
    now?: Date;
  } = {},
): Promise<MineRow[]> {
  const day = await orgDay(s, filter.now);
  const rows = await listMyRequests(s, { status: filter.status, limit: 100 });
  const pending = rows.filter((r) => r.status === 'pending').map((r) => r.id);
  const steps = pending.length
    ? await s.tx
        .select({ requestId: approvalRequestSteps.requestId, name: approvalRequestSteps.name })
        .from(approvalRequestSteps)
        .where(
          and(
            eq(approvalRequestSteps.orgId, s.actor.orgId),
            inArray(approvalRequestSteps.requestId, pending),
            eq(approvalRequestSteps.status, 'active'),
          ),
        )
    : [];
  const stepOf = new Map(steps.map((x) => [x.requestId, x.name]));
  const closed = await closedByHr(s, rows);
  return rows.map((r) => ({
    id: r.id,
    entityType: r.entityType,
    entityId: r.entityId,
    title: r.title,
    status: r.status,
    submittedAt: r.submittedAt.toISOString(),
    submittedOn: dateIn(day.timeZone, r.submittedAt),
    waitingDays: Math.max(0, daysBetween(dateIn(day.timeZone, r.submittedAt), day.today)),
    stepName: stepOf.get(r.id) ?? null,
    canWithdraw: r.status === 'pending' || r.status === 'sent_back',
    closedByHr: closed.has(r.id),
  }));
}

export interface DelegationView {
  id: string;
  direction: 'given' | 'received';
  /** The other person. */
  otherName: string | null;
  startsOn: string;
  endsOn: string;
  entityTypes: string[] | null;
  reason: string | null;
  state: 'upcoming' | 'active' | 'ended' | 'revoked';
}

function stateOf(row: DelegationRow, today: string): DelegationView['state'] {
  if (row.revokedAt) return 'revoked';
  if (row.endsOn < today) return 'ended';
  if (row.startsOn > today) return 'upcoming';
  return 'active';
}

export async function delegationsView(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{ today: string; delegations: DelegationView[] }> {
  const day = await orgDay(s, options.now);
  const rows = await listMyDelegations(s);
  const names = await namesOfUsers(
    s,
    rows.flatMap((r) => [r.delegatorId, r.delegateId]),
  );
  const me = s.actor.userId;
  return {
    today: day.today,
    delegations: rows.map((r) => {
      const given = r.delegatorId === me;
      return {
        id: r.id,
        direction: given ? ('given' as const) : ('received' as const),
        otherName: names.get(given ? r.delegateId : r.delegatorId) ?? null,
        startsOn: r.startsOn,
        endsOn: r.endsOn,
        entityTypes: r.entityTypes ?? null,
        reason: r.reason,
        state: stateOf(r, day.today),
      };
    }),
  };
}

export interface DelegateCandidate {
  userId: string;
  name: string;
  title: string | null;
}

/**
 * Colleagues the person may hand approvals to: staff with a login, found by name (people the
 * directory shows the viewer come with their role title), never themselves, and only colleagues
 * (`colleaguesAmong`: not an external committee member, not a login with no role and no
 * employment). Names only, no other detail, so a manager can pick a colleague in another team; the
 * engine asks the same question again when the delegation is made and each time it is used.
 */
export async function delegateCandidates(
  s: ScopedSession,
  q: string,
): Promise<DelegateCandidate[]> {
  // Only a colleague hands approvals to colleagues: a login that is neither employed nor holds the
  // colleague read (an external committee member) is told nobody, so it cannot list the staff.
  const day = await businessToday(s.tx, s.actor.orgId);
  if (!(await isColleague(s, day))) return [];
  const term = q.trim();
  const escaped = term.replace(/[\\%_]/g, (c) => `\\${c}`);
  const rows = await listDirectory(s, { q: term, limit: 20 });
  const staff = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        eq(users.orgId, s.actor.orgId),
        eq(users.userType, 'staff'),
        eq(users.status, 'active'),
        ilike(users.name, `%${escaped}%`),
      ),
    )
    .orderBy(users.name)
    .limit(20);
  const ids = rows.map((r) => r.personId);
  const logins = ids.length
    ? await s.tx
        .select({ id: people.id, userId: people.userId })
        .from(people)
        .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, ids)))
    : [];
  const userOf = new Map(logins.filter((l) => l.userId).map((l) => [l.id, l.userId as string]));
  const out = new Map<string, DelegateCandidate>();
  for (const r of rows) {
    const userId = userOf.get(r.personId);
    if (userId && userId !== s.actor.userId) {
      out.set(userId, { userId, name: r.fullName, title: r.title });
    }
  }
  for (const u of staff) {
    if (u.id !== s.actor.userId && !out.has(u.id))
      out.set(u.id, { userId: u.id, name: u.name, title: null });
  }
  // Nobody is offered whom the engine would refuse as a delegate.
  const colleagues = await colleaguesAmong(s, [...out.keys()], day);
  return [...out.values()]
    .filter((candidate) => colleagues.has(candidate.userId))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 20);
}
