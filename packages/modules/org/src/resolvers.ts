import { and, eq, or } from '@solarhr/db/orm';
import { employments, people, type Executor } from '@solarhr/db';
import {
  registerApproverResolver,
  registerSubjectResolver,
  ScopedSession,
  systemActor,
  getFieldCipher,
  type ApproverResolverInput,
} from '@solarhr/core';
import {
  departmentHeadNode,
  descendantsOf,
  indexNodes,
  loadNodes,
  managerOfNode,
  type PositionNode,
} from './structure';
import { orgToday } from './util';

/*
 * Reporting-line resolvers for the approval engine and the team/self subject scopes. They read
 * the organisation as of the request date, unscoped (they are system logic, not a user's view).
 *
 * "Vacant manager": a seat whose holder is missing (or has no login to act with) is passed over
 * and the next filled seat up the reporting line is used.
 */

const hasLogin = (node: PositionNode) => node.holder?.userId != null;

/** Nearest seat at or above `start` (exclusive when `skipStart`) whose holder has a login. */
function firstActing(
  index: ReadonlyMap<string, PositionNode>,
  startId: string | null,
  avoid: ReadonlySet<string>,
): PositionNode | null {
  const seen = new Set<string>();
  let cursor = startId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const node = index.get(cursor);
    if (!node) return null;
    if (hasLogin(node) && !avoid.has(node.holder!.userId!)) return node;
    cursor = node.reportsToPositionId;
  }
  return null;
}

async function personPosition(
  ex: Executor,
  orgId: string,
  subject: string,
  asOf: string,
): Promise<string[]> {
  const rows = await ex
    .select({
      positionId: employments.positionId,
      start: employments.startDate,
      end: employments.endDate,
    })
    .from(people)
    .innerJoin(employments, eq(employments.personId, people.id))
    .where(and(eq(people.orgId, orgId), or(eq(people.userId, subject), eq(people.id, subject))));
  return rows
    .filter((row) => row.start <= asOf && (row.end === null || row.end >= asOf))
    .map((row) => row.positionId);
}

/** The reporting manager of the request's subject (default: its maker), as of the request date. */
export async function resolveReportingManager(input: ApproverResolverInput): Promise<string[]> {
  const { session, request, facts, onDate } = input;
  const orgId = session.actor.orgId;
  const subject =
    typeof facts.subjectId === 'string' && facts.subjectId ? facts.subjectId : request.makerId;
  const seats = await personPosition(session.tx, orgId, subject, onDate);
  if (seats.length === 0) return [];
  const index = indexNodes(await loadNodes(session.tx, orgId, onDate));
  const avoid = new Set([request.makerId, ...(request.submittedBy ? [request.submittedBy] : [])]);
  for (const seat of seats) {
    const node = index.get(seat);
    const manager = node ? firstActing(index, node.reportsToPositionId, avoid) : null;
    if (manager) return [manager.holder!.userId!];
  }
  return [];
}

/**
 * Everyone whose reporting manager `userId` is on a date: the people below the user's seat up to the
 * next seat that someone who can sign in holds.
 */
export async function peopleReportingTo(
  ex: Executor,
  orgId: string,
  userId: string,
  asOf: string,
): Promise<{ personId: string; userId: string | null; fullName: string }[]> {
  const nodes = await loadNodes(ex, orgId, asOf);
  const index = indexNodes(nodes);
  return nodes.flatMap((node) => {
    const holder = node.holder;
    if (!holder || holder.userId === userId) return [];
    const manager = firstActing(index, node.reportsToPositionId, new Set([holder.userId ?? '']));
    return manager?.holder?.userId === userId
      ? [{ personId: holder.personId, userId: holder.userId, fullName: holder.fullName }]
      : [];
  });
}

/**
 * The head of the request's department (facts.departmentId, else the subject's department). If
 * the head seat is vacant, or the head is the maker, the next acting seat up the line is used.
 */
export async function resolveDepartmentHead(input: ApproverResolverInput): Promise<string[]> {
  const { session, request, facts, onDate } = input;
  const orgId = session.actor.orgId;
  const nodes = await loadNodes(session.tx, orgId, onDate);
  const index = indexNodes(nodes);
  let departmentId =
    typeof facts.departmentId === 'string' && facts.departmentId
      ? facts.departmentId
      : request.departmentId;
  if (!departmentId) {
    const subject =
      typeof facts.subjectId === 'string' && facts.subjectId ? facts.subjectId : request.makerId;
    const seat = (await personPosition(session.tx, orgId, subject, onDate))[0];
    departmentId = seat ? (index.get(seat)?.departmentId ?? null) : null;
  }
  if (!departmentId) return [];
  const head = departmentHeadNode(nodes, departmentId);
  if (!head) return [];
  const avoid = new Set([request.makerId, ...(request.submittedBy ? [request.submittedBy] : [])]);
  const acting = firstActing(index, head.positionId, avoid);
  return acting ? [acting.holder!.userId!] : [];
}

/** Ids that stand for the actor in subject columns: the user id and the linked person id. */
async function selfIds(db: Executor, orgId: string, userId: string): Promise<string[]> {
  const rows = await db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, orgId), eq(people.userId, userId)));
  return [userId, ...rows.map((row) => row.id)];
}

let registered = false;

/** Registers `reporting_manager`, `department_head` and the team/self subject resolver (idempotent). */
export function registerOrgResolvers(): void {
  if (registered) return;
  registered = true;
  registerApproverResolver('reporting_manager', resolveReportingManager);
  registerApproverResolver('department_head', resolveDepartmentHead);
  registerSubjectResolver({
    self: async ({ db, actor }) => (actor.userId ? selfIds(db, actor.orgId, actor.userId) : []),
    team: async ({ db, actor }) => {
      if (!actor.userId) return [];
      const asOf = await orgToday(db, actor.orgId);
      const seats = await personPosition(db, actor.orgId, actor.userId, asOf);
      if (seats.length === 0) return [];
      const nodes = await loadNodes(db, actor.orgId, asOf);
      const ids = new Set<string>();
      for (const seat of seats) {
        for (const node of descendantsOf(nodes, seat)) {
          if (!node.holder) continue;
          ids.add(node.holder.personId);
          if (node.holder.userId) ids.add(node.holder.userId);
        }
      }
      ids.delete(actor.userId);
      return [...ids];
    },
  });
}

export { managerOfNode, ScopedSession, systemActor, getFieldCipher };
