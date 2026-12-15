import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import {
  employments,
  people,
  positionChangeRequests,
  positions,
  positionVersions,
} from '@solarhr/db';
import { NotFoundError, type ScopedSession } from '@solarhr/core';
import { orgPermissions as p } from './permissions';
import { changeRequestsResource, positionsResource } from './resources';
import {
  descendantsOf,
  directReportsOf,
  indexNodes,
  loadNodes,
  managerOfNode,
  type HolderRef,
  type PositionNode,
} from './structure';
import { withApprovalIds, type ChangeRequestView } from './changes';
import { maskPhone } from './people';
import { orgToday } from './util';

/*
 * Position services (ORG-02). Every read is "as of" a date (default: today in the org's time zone)
 * and scoped: a department-scoped user sees only their departments' positions.
 */

export interface PersonView {
  personId: string;
  fullName: string;
  workEmail: string | null;
  /** Masked (`+91 ••••• ••123`) unless the viewer holds `org.person.contact.read`. */
  phone: string | null;
  phoneMasked: boolean;
  startDate: string;
}

export interface PositionView extends Omit<PositionNode, 'holder'> {
  /** Someone is employed in the seat (derived). */
  filled: boolean;
  /** The holder, when the viewer may see people in this seat. */
  holder: PersonView | null;
}

async function present(s: ScopedSession, node: PositionNode): Promise<PositionView> {
  const { holder, ...rest } = node;
  let view: PersonView | null = null;
  if (holder && (await s.allows(positionsResource, p['org.person.read'], rowOf(s, node)))) {
    const contact = await s.allows(positionsResource, p['org.person.contact.read'], rowOf(s, node));
    view = personView(holder, contact);
  }
  return { ...rest, filled: holder !== null, holder: view };
}

/** One at a time: `present` may read the viewer's team on the session's one connection. */
async function presentAll(s: ScopedSession, nodes: readonly PositionNode[]) {
  const views: PositionView[] = [];
  for (const node of nodes) views.push(await present(s, node));
  return views;
}

const rowOf = (s: ScopedSession, node: PositionNode) => ({
  orgId: s.actor.orgId,
  departmentId: node.departmentId,
  legalEntityId: node.legalEntityId,
});

export function personView(holder: HolderRef, canSeeContact: boolean): PersonView {
  return {
    personId: holder.personId,
    fullName: holder.fullName,
    workEmail: holder.workEmail,
    phone: canSeeContact ? holder.phone : maskPhone(holder.phone),
    phoneMasked: !canSeeContact && holder.phone !== null,
    startDate: holder.startDate,
  };
}

export interface PositionFilter {
  departmentIds?: string[] | undefined;
  gradeIds?: string[] | undefined;
  legalEntityIds?: string[] | undefined;
  statuses?: PositionNode['status'][] | undefined;
  /** Only active seats nobody holds. */
  vacantOnly?: boolean | undefined;
  /** Only seats whose reporting line is still an unconfirmed proposal. */
  unconfirmedLines?: boolean | undefined;
}

function matches(node: PositionNode, filter: PositionFilter): boolean {
  if (filter.departmentIds?.length && !filter.departmentIds.includes(node.departmentId))
    return false;
  if (filter.gradeIds?.length && !filter.gradeIds.includes(node.gradeId)) return false;
  if (
    filter.legalEntityIds?.length &&
    !(node.legalEntityId && filter.legalEntityIds.includes(node.legalEntityId))
  )
    return false;
  if (filter.statuses?.length && !filter.statuses.includes(node.status)) return false;
  if (filter.vacantOnly && !node.vacant) return false;
  if (filter.unconfirmedLines && !(node.reportsToInferred && node.reportsToPositionId))
    return false;
  return true;
}

async function scopedNodes(s: ScopedSession, asOf: string, extra?: ReturnType<typeof eq>) {
  const scope = await s.where(positionsResource, p['org.position.read']);
  return loadNodes(s.tx, s.actor.orgId, asOf, extra ? and(scope, extra) : scope);
}

/** Positions (with their version and holder) in force on `asOf`, within the viewer's scope. */
export async function positionsAsOf(
  s: ScopedSession,
  options: { asOf?: string; filter?: PositionFilter } = {},
): Promise<PositionView[]> {
  const asOf = options.asOf ?? (await orgToday(s.tx, s.actor.orgId));
  const nodes = (await scopedNodes(s, asOf)).filter((node) => matches(node, options.filter ?? {}));
  return presentAll(s, nodes);
}

/** One position as of a date; NotFoundError when it does not exist there or is out of scope. */
export async function getPositionAsOf(
  s: ScopedSession,
  positionId: string,
  asOf?: string,
): Promise<PositionView> {
  const date = asOf ?? (await orgToday(s.tx, s.actor.orgId));
  const [node] = await scopedNodes(s, date, eq(positionVersions.positionId, positionId));
  if (!node) throw new NotFoundError();
  return present(s, node);
}

/** Who holds the seat on the date, or null when it is vacant. */
export async function currentHolder(
  s: ScopedSession,
  positionId: string,
  asOf?: string,
): Promise<PersonView | null> {
  const view = await getPositionAsOf(s, positionId, asOf);
  return view.holder;
}

/** Active seats with nobody employed in them on the date. */
export async function vacancies(
  s: ScopedSession,
  options: { asOf?: string; filter?: PositionFilter } = {},
): Promise<PositionView[]> {
  return positionsAsOf(s, {
    ...(options.asOf ? { asOf: options.asOf } : {}),
    filter: { ...options.filter, vacantOnly: true },
  });
}

/**
 * The manager of a seat: the seat it reports to or, when that one is vacant, the next filled seat
 * up the line. Needs read access to the seat itself; the line is followed across departments.
 */
export async function managerOf(
  s: ScopedSession,
  positionId: string,
  asOf?: string,
): Promise<{ manager: PositionView | null; skippedVacant: PositionView[] }> {
  const date = asOf ?? (await orgToday(s.tx, s.actor.orgId));
  await getPositionAsOf(s, positionId, date);
  const all = await loadNodes(s.tx, s.actor.orgId, date);
  const { manager, skipped } = managerOfNode(indexNodes(all), positionId);
  return {
    manager: manager ? await present(s, manager) : null,
    skippedVacant: await presentAll(s, skipped),
  };
}

/** Direct reports of a seat (or everyone below it with `deep`), limited to what the viewer may read. */
export async function reportsOf(
  s: ScopedSession,
  positionId: string,
  options: { asOf?: string; deep?: boolean } = {},
): Promise<PositionView[]> {
  const date = options.asOf ?? (await orgToday(s.tx, s.actor.orgId));
  await getPositionAsOf(s, positionId, date);
  const all = await loadNodes(s.tx, s.actor.orgId, date);
  const found = options.deep ? descendantsOf(all, positionId) : directReportsOf(all, positionId);
  const visible = new Set((await scopedNodes(s, date)).map((node) => node.positionId));
  return presentAll(
    s,
    found.filter((node) => visible.has(node.positionId)),
  );
}

export interface PositionVersionRow {
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: PositionNode['status'];
  title: string;
  departmentId: string;
  gradeId: string;
  legalEntityId: string | null;
  reportsToPositionId: string | null;
  reportsToInferred: boolean;
  changeReason: string | null;
}

export interface PositionHistory {
  versions: PositionVersionRow[];
  holders: (PersonView & { employmentId: string; endDate: string | null })[];
  changes: ChangeRequestView[];
}

/** Versions, holders and change requests of a seat, oldest first. */
export async function positionHistory(
  s: ScopedSession,
  positionId: string,
): Promise<PositionHistory> {
  const scope = await s.where(positionsResource, p['org.position.read']);
  const versions = await s.tx
    .select()
    .from(positionVersions)
    .where(and(scope, eq(positionVersions.positionId, positionId)))
    .orderBy(asc(positionVersions.effectiveFrom));
  if (versions.length === 0) throw new NotFoundError();
  const latest = versions[versions.length - 1]!;
  const row = {
    orgId: s.actor.orgId,
    departmentId: latest.departmentId,
    legalEntityId: latest.legalEntityId,
  };
  const canSeePeople = await s.allows(positionsResource, p['org.person.read'], row);
  const canSeeContact = await s.allows(positionsResource, p['org.person.contact.read'], row);
  const heldBy = canSeePeople
    ? await s.tx
        .select({ employment: employments, person: people })
        .from(employments)
        .innerJoin(people, eq(people.id, employments.personId))
        .where(and(eq(employments.orgId, s.actor.orgId), eq(employments.positionId, positionId)))
        .orderBy(asc(employments.startDate))
    : [];
  const changeScope = await s.where(changeRequestsResource, p['org.position.read']);
  const changes = await s.tx
    .select()
    .from(positionChangeRequests)
    .where(and(changeScope, eq(positionChangeRequests.positionId, positionId)))
    .orderBy(desc(positionChangeRequests.createdAt));
  return {
    versions: versions.map((v) => ({
      id: v.id,
      effectiveFrom: v.effectiveFrom,
      effectiveTo: v.effectiveTo,
      status: v.status,
      title: v.title,
      departmentId: v.departmentId,
      gradeId: v.gradeId,
      legalEntityId: v.legalEntityId,
      reportsToPositionId: v.reportsToPositionId,
      reportsToInferred: v.reportsToInferred,
      changeReason: v.changeReason,
    })),
    holders: heldBy.map(({ employment, person }) => ({
      employmentId: employment.id,
      endDate: employment.endDate,
      ...personView(
        {
          employmentId: employment.id,
          personId: person.id,
          userId: person.userId,
          fullName: person.fullName,
          workEmail: person.workEmail,
          phone: person.phone,
          startDate: employment.startDate,
          endDate: employment.endDate,
        },
        canSeeContact,
      ),
    })),
    changes: await withApprovalIds(s, changes),
  };
}

/** Position ids of the code list (for lookups by position code in tests and tools). */
export async function positionIdsByCode(
  s: ScopedSession,
  codes: string[],
): Promise<Map<string, string>> {
  if (codes.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: positions.id, code: positions.code })
    .from(positions)
    .where(and(eq(positions.orgId, s.actor.orgId), inArray(positions.code, codes)));
  return new Map(rows.map((row) => [row.code, row.id]));
}
