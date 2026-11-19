import { and, asc, eq, gte, isNull, lte, or, type SQL } from '@solarhr/db/orm';
import { employments, people, positions, positionVersions, type Executor } from '@solarhr/db';

/*
 * Reading the organisation "as of" a date. A position's attributes come from the version in force
 * on that date; its holder from the employment that covers it. Nothing here stores filled/vacant:
 * `vacant` is derived (active seat, nobody employed in it).
 *
 * These functions are plain data access on an executor (no permission checks). Services wrap them
 * with the scope helper; approver resolvers use them directly.
 */

export interface HolderRef {
  employmentId: string;
  personId: string;
  /** The staff login of the person, once one exists. */
  userId: string | null;
  fullName: string;
  workEmail: string | null;
  phone: string | null;
  startDate: string;
  endDate: string | null;
}

export interface PositionNode {
  positionId: string;
  code: string;
  importRef: string | null;
  versionId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: 'active' | 'frozen' | 'planned' | 'closed';
  title: string;
  designationId: string | null;
  departmentId: string;
  gradeId: string;
  legalEntityId: string | null;
  locationId: string | null;
  costCentreId: string | null;
  reportsToPositionId: string | null;
  reportsToInferred: boolean;
  isDepartmentHead: boolean;
  holder: HolderRef | null;
  /** Derived: an active seat with nobody employed in it on the date. */
  vacant: boolean;
}

/** `v.effective_from <= d and (v.effective_to is null or v.effective_to >= d)` */
export function versionInForce(asOf: string): SQL {
  return and(
    lte(positionVersions.effectiveFrom, asOf),
    or(isNull(positionVersions.effectiveTo), gte(positionVersions.effectiveTo, asOf)),
  )!;
}

function employmentInForce(asOf: string): SQL {
  return and(
    lte(employments.startDate, asOf),
    or(isNull(employments.endDate), gte(employments.endDate, asOf)),
  )!;
}

/**
 * Every position that has a version in force on `asOf`, with its holder. `where` narrows it
 * (callers pass the scope condition on `position_versions`).
 */
export async function loadNodes(
  ex: Executor,
  orgId: string,
  asOf: string,
  where?: SQL,
): Promise<PositionNode[]> {
  const rows = await ex
    .select({
      positionId: positions.id,
      code: positions.code,
      importRef: positions.importRef,
      version: positionVersions,
      employmentId: employments.id,
      personId: people.id,
      userId: people.userId,
      fullName: people.fullName,
      workEmail: people.workEmail,
      phone: people.phone,
      startDate: employments.startDate,
      endDate: employments.endDate,
    })
    .from(positionVersions)
    .innerJoin(positions, eq(positions.id, positionVersions.positionId))
    .leftJoin(
      employments,
      and(
        eq(employments.positionId, positionVersions.positionId),
        eq(employments.orgId, orgId),
        employmentInForce(asOf),
      ),
    )
    .leftJoin(people, and(eq(people.id, employments.personId), eq(people.orgId, orgId)))
    .where(and(eq(positionVersions.orgId, orgId), versionInForce(asOf), where))
    .orderBy(asc(positions.code));
  return rows.map((row) => {
    const holder: HolderRef | null =
      row.employmentId && row.personId && row.fullName !== null
        ? {
            employmentId: row.employmentId,
            personId: row.personId,
            userId: row.userId,
            fullName: row.fullName,
            workEmail: row.workEmail,
            phone: row.phone,
            startDate: row.startDate!,
            endDate: row.endDate,
          }
        : null;
    const v = row.version;
    return {
      positionId: row.positionId,
      code: row.code,
      importRef: row.importRef,
      versionId: v.id,
      effectiveFrom: v.effectiveFrom,
      effectiveTo: v.effectiveTo,
      status: v.status,
      title: v.title,
      designationId: v.designationId,
      departmentId: v.departmentId,
      gradeId: v.gradeId,
      legalEntityId: v.legalEntityId,
      locationId: v.locationId,
      costCentreId: v.costCentreId,
      reportsToPositionId: v.reportsToPositionId,
      reportsToInferred: v.reportsToInferred,
      isDepartmentHead: v.isDepartmentHead,
      holder,
      vacant: v.status === 'active' && holder === null,
    };
  });
}

/** Index of nodes by position id, for walking reporting lines. */
export function indexNodes(nodes: readonly PositionNode[]): Map<string, PositionNode> {
  return new Map(nodes.map((node) => [node.positionId, node]));
}

const filled = (node: PositionNode) => node.holder !== null;

/**
 * The manager of a position: the position it reports to, or, when that seat is vacant (or its
 * holder has left), the next filled position up the line. `skipped` lists the vacant seats passed.
 */
export function managerOfNode(
  index: ReadonlyMap<string, PositionNode>,
  positionId: string,
): { manager: PositionNode | null; skipped: PositionNode[] } {
  const skipped: PositionNode[] = [];
  const seen = new Set<string>([positionId]);
  let cursor = index.get(positionId)?.reportsToPositionId ?? null;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const node = index.get(cursor);
    if (!node) break;
    if (filled(node)) return { manager: node, skipped };
    skipped.push(node);
    cursor = node.reportsToPositionId;
  }
  return { manager: null, skipped };
}

/** Direct reports (seats whose reports-to is `positionId`), in code order. */
export function directReportsOf(
  nodes: readonly PositionNode[],
  positionId: string,
): PositionNode[] {
  return nodes.filter((node) => node.reportsToPositionId === positionId);
}

/** Everyone below `positionId`, nearest first (breadth-first), loops cannot occur and are ignored. */
export function descendantsOf(nodes: readonly PositionNode[], positionId: string): PositionNode[] {
  const children = new Map<string, PositionNode[]>();
  for (const node of nodes) {
    if (!node.reportsToPositionId) continue;
    const list = children.get(node.reportsToPositionId) ?? [];
    list.push(node);
    children.set(node.reportsToPositionId, list);
  }
  const result: PositionNode[] = [];
  const seen = new Set<string>([positionId]);
  let frontier = [positionId];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const child of children.get(id) ?? []) {
        if (seen.has(child.positionId)) continue;
        seen.add(child.positionId);
        result.push(child);
        next.push(child.positionId);
      }
    }
    frontier = next;
  }
  return result;
}

/** True when pointing `positionId` at `newManagerId` would create a loop. */
export function wouldCreateLoop(
  index: ReadonlyMap<string, PositionNode>,
  positionId: string,
  newManagerId: string,
): boolean {
  const seen = new Set<string>();
  let cursor: string | null = newManagerId;
  while (cursor && !seen.has(cursor)) {
    if (cursor === positionId) return true;
    seen.add(cursor);
    cursor = index.get(cursor)?.reportsToPositionId ?? null;
  }
  return false;
}

/** The head of a department on the date (the seat flagged as head), if any. */
export function departmentHeadNode(
  nodes: readonly PositionNode[],
  departmentId: string,
): PositionNode | null {
  return (
    nodes.find(
      (node) =>
        node.departmentId === departmentId && node.isDepartmentHead && node.status !== 'closed',
    ) ?? null
  );
}

/** Nearest filled seat at or above `positionId` (the seat itself counts). */
export function filledAtOrAbove(
  index: ReadonlyMap<string, PositionNode>,
  positionId: string,
): PositionNode | null {
  const node = index.get(positionId);
  if (!node) return null;
  if (filled(node)) return node;
  return managerOfNode(index, positionId).manager;
}
