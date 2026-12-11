import { and, eq, inArray, sql, type SQL } from '@solarhr/db/orm';
import { approvalRequests, people } from '@solarhr/db';
import type { AnyPgColumn } from '@solarhr/db/pg-core';
import type { ScopedSession } from '../access/scope';
import {
  entityTypesHiddenFromSubject,
  findApprovalEntity,
  type ApprovalRequestRow,
} from './registry';

/*
 * The subject rule: the person a request is about never approves it. A request names its subject
 * in `facts.subjectId` (stored in `approval_requests.subject_id`), as a person id or a user id; the
 * subject's user is the id itself (when it is a user id) and the user linked to the person (when
 * it is a person id). Uuids never collide, so the union is safe. The link is read when the check
 * runs, never copied, so a check at decision time holds even if assignment data is stale.
 */

/** User ids that stand for the request's subject (empty when the request names none). */
export async function subjectUserIds(
  s: ScopedSession,
  request: ApprovalRequestRow,
): Promise<Set<string>> {
  const named = new Set<string>(request.subjectId ? [request.subjectId] : []);
  const current = findApprovalEntity(request.entityType)?.currentSubjects;
  if (current) for (const id of await current(s, request)) named.add(id);
  const ids = new Set<string>(named);
  if (named.size === 0) return ids;
  const rows = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, [...named])));
  for (const row of rows) if (row.userId) ids.add(row.userId);
  return ids;
}

/**
 * SQL that holds when the user `user` (a column or a uuid expression) is NOT the subject of the
 * `approval_requests` row in the query. For inbox queries that join approval_requests.
 */
export function notSubjectOfRequest(user: AnyPgColumn | SQL): SQL {
  return sql`(${approvalRequests.subjectId} is null or (${approvalRequests.subjectId} <> ${user} and not exists (select 1 from ${people} where ${people.orgId} = ${approvalRequests.orgId} and ${people.id} = ${approvalRequests.subjectId} and ${people.userId} = ${user})))`;
}

/** Statuses during which a `hiddenFromSubject` request stays hidden from its subject. */
export const OPEN_FOR_SUBJECT_HIDING = ['pending', 'sent_back'] as const;

/** A request of a `hiddenFromSubject` type, still open, that `user` is the subject of and did not make. */
export async function hiddenFromViewer(
  s: ScopedSession,
  request: ApprovalRequestRow,
  user: string,
): Promise<boolean> {
  if (!findApprovalEntity(request.entityType)?.hiddenFromSubject) return false;
  if (!(OPEN_FOR_SUBJECT_HIDING as readonly string[]).includes(request.status)) return false;
  if (request.makerId === user || request.submittedBy === user) return false;
  return (await subjectUserIds(s, request)).has(user);
}

/**
 * SQL that holds for every `approval_requests` row `user` may be shown as far as subject hiding is
 * concerned: any row not of a hidden type, decided, made or submitted by them, or not about them.
 */
export function notHiddenFromSubject(user: string): SQL {
  const hidden = entityTypesHiddenFromSubject();
  if (hidden.length === 0) return sql`true`;
  return sql`(${approvalRequests.entityType} not in (${sql.join(
    hidden.map((type) => sql`${type}`),
    sql`, `,
  )}) or ${approvalRequests.status} not in ('pending', 'sent_back')
     or ${approvalRequests.makerId} = ${user}::uuid or ${approvalRequests.submittedBy} = ${user}::uuid
     or ${notSubjectOfRequest(sql`${user}::uuid`)})`;
}
