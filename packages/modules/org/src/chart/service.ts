import { and, asc, desc, eq, inArray, lte } from '@solarhr/db/orm';
import {
  costCentres,
  departments,
  designations,
  employments,
  grades,
  legalEntities,
  locations,
  positionChangeRequests,
  positions,
} from '@solarhr/db';
import { NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { withApprovalIds } from '../changes';
import { getJobDescription, type JobDescriptionVersion } from '../job-description';
import { orgPermissions as p } from '../permissions';
import { changeRequestsResource, positionsResource } from '../resources';
import { loadNodes, managerOfNode, indexNodes, type PositionNode } from '../structure';
import { dayAfter, orgToday } from '../util';
import { aggregateHeadcount, type HeadcountPlan } from './headcount';
import { trimToScope, type ChartNode, type PendingLine } from './tree';

/*
 * Chart services (ORG-04 to ORG-07): the data the org chart, the hire-for-this-seat sheet and the
 * headcount plan draw on. Read-only: changes go through `proposeChange` (approval) and
 * `confirmReportingLine`, never from here. Every read is scoped and "as of" a date.
 */

export interface ChartDepartment {
  id: string;
  name: string;
  /** 1–8, stable for a department: the order of names in the organisation. */
  tint: number;
}

export interface ChartData {
  asOf: string;
  nodes: ChartNode[];
  departments: ChartDepartment[];
  /** The viewer sees only part of the organisation (some seats are context for the line upward). */
  restricted: boolean;
}

async function departmentList(
  s: ScopedSession,
  ids?: ReadonlySet<string>,
): Promise<ChartDepartment[]> {
  const rows = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.orgId, s.actor.orgId))
    .orderBy(asc(departments.name), asc(departments.id));
  return rows
    .map((row, index) => ({ id: row.id, name: row.name, tint: (index % 8) + 1 }))
    .filter((row) => !ids || ids.has(row.id));
}

async function gradeRanks(s: ScopedSession) {
  const rows = await s.tx
    .select({ id: grades.id, code: grades.code, label: grades.label, rank: grades.rank })
    .from(grades)
    .where(eq(grades.orgId, s.actor.orgId))
    .orderBy(asc(grades.rank), asc(grades.code));
  return rows;
}

async function pendingLines(
  s: ScopedSession,
  visible: ReadonlySet<string>,
): Promise<Map<string, PendingLine>> {
  const scope = await s.where(changeRequestsResource, p['org.position.read']);
  const rows = await s.tx
    .select()
    .from(positionChangeRequests)
    .where(and(scope, inArray(positionChangeRequests.status, ['pending', 'sent_back'])))
    .orderBy(desc(positionChangeRequests.createdAt));
  const views = await withApprovalIds(s, rows);
  const approvalOf = new Map(views.map((view) => [view.id, view.approvalRequestId]));
  const out = new Map<string, PendingLine>();
  for (const row of rows) {
    if (!row.positionId || !visible.has(row.positionId) || out.has(row.positionId)) continue;
    const values = (row.payload as { values?: { reportsToPositionId?: unknown } }).values;
    out.set(row.positionId, {
      requestId: row.id,
      approvalRequestId: approvalOf.get(row.id) ?? null,
      kind: row.kind,
      effectiveFrom: row.effectiveFrom,
      newParentId:
        typeof values?.reportsToPositionId === 'string' ? values.reportsToPositionId : null,
    });
  }
  return out;
}

/**
 * The organisation as of a date, ready to draw: seats the viewer may read, the seats above them as
 * context (marked), holders where the viewer may see people, and which seats wait for a decision on
 * a change. Closed seats are left out.
 */
export async function orgChartAsOf(
  s: ScopedSession,
  options: { asOf?: string } = {},
): Promise<ChartData> {
  const orgId = s.actor.orgId;
  const asOf = options.asOf ?? (await orgToday(s.tx, orgId));
  const scope = await s.where(positionsResource, p['org.position.read']);
  const everyone = (await loadNodes(s.tx, orgId, asOf)).filter((node) => node.status !== 'closed');
  const mine = new Set(
    (await loadNodes(s.tx, orgId, asOf, scope))
      .filter((node) => node.status !== 'closed')
      .map((node) => node.positionId),
  );
  const ranks = new Map((await gradeRanks(s)).map((g) => [g.id, g]));
  const present = new Set(everyone.map((node) => node.positionId));
  const flat: ChartNode[] = [];
  for (const node of everyone) {
    let holderName: string | null = null;
    let holderPersonId: string | null = null;
    if (
      node.holder &&
      (await s.allows(positionsResource, p['org.person.read'], {
        orgId,
        departmentId: node.departmentId,
        legalEntityId: node.legalEntityId,
      }))
    ) {
      holderName = node.holder.fullName;
      holderPersonId = node.holder.personId;
    }
    const grade = ranks.get(node.gradeId);
    flat.push({
      id: node.positionId,
      code: node.code,
      title: node.title,
      departmentId: node.departmentId,
      gradeId: node.gradeId,
      gradeCode: grade?.code ?? '',
      gradeRank: grade?.rank ?? 99,
      status: node.status,
      vacant: node.vacant,
      holderName,
      holderPersonId: node.holder ? (holderPersonId ?? 'hidden') : null,
      parentId:
        node.reportsToPositionId && present.has(node.reportsToPositionId)
          ? node.reportsToPositionId
          : null,
      inferred: node.reportsToInferred && node.reportsToPositionId !== null,
      isDepartmentHead: node.isDepartmentHead,
      context: false,
      own: node.holder?.userId != null && node.holder.userId === s.actor.userId,
      pending: null,
    });
  }
  const trimmed = trimToScope(flat, mine);
  const shown = new Set(trimmed.map((node) => node.id));
  const pending = await pendingLines(s, shown);
  const nodes = trimmed.map((node) => ({ ...node, pending: pending.get(node.id) ?? null }));
  const deptIds = new Set(nodes.map((node) => node.departmentId));
  return {
    asOf,
    nodes,
    departments: await departmentList(s, deptIds),
    restricted: nodes.some((node) => node.context),
  };
}

// ── hire for this seat ───────────────────────────────────────────────────────────────────────────

export interface RequisitionDraft {
  positionId: string;
  code: string;
  asOf: string;
  title: string;
  designation: { id: string; name: string } | null;
  department: { id: string; name: string };
  grade: { id: string; code: string; label: string };
  legalEntity: { id: string; code: string; name: string } | null;
  location: { id: string; name: string } | null;
  costCentre: { id: string; code: string } | null;
  /** The seat it reports to (the line), and the filled seat that acts as manager above it. */
  reportsTo: { positionId: string; title: string; holderName: string | null } | null;
  actingManager: { positionId: string; title: string; holderName: string | null } | null;
  jobDescription: Pick<
    JobDescriptionVersion,
    'summary' | 'responsibilities' | 'requirements' | 'version'
  > | null;
  /** `new_seat`: nobody has held it. `replacement`: a previous holder is no longer in it. */
  kind: 'new_seat' | 'replacement';
  /** Set when the previous holder left the company (the last day in the seat). */
  previousHolderLeftOn: string | null;
  /** Set instead when they moved to another seat: the day the move took effect. Not a departure. */
  previousHolderMovedOn: string | null;
}

/**
 * What a requisition should be pre-filled with for a vacant seat. Nothing is created or saved:
 * the requisition module (WP-13) turns this into a draft. Only an active seat nobody holds can be
 * hired for.
 */
export async function requisitionDraftFromPosition(
  s: ScopedSession,
  positionId: string,
  asOf?: string,
): Promise<RequisitionDraft> {
  const orgId = s.actor.orgId;
  const date = asOf ?? (await orgToday(s.tx, orgId));
  const scope = await s.where(positionsResource, p['org.position.read']);
  const nodes = await loadNodes(s.tx, orgId, date);
  const index = indexNodes(nodes);
  const [visible] = await loadNodes(s.tx, orgId, date, and(scope, eq(positions.id, positionId)));
  const node = visible && index.get(visible.positionId);
  if (!node) throw new NotFoundError();
  if (node.status !== 'active') throw new ValidationError('errors.org.chart.notHireable');
  if (!node.vacant) throw new ValidationError('errors.org.chart.notVacant');

  const [department] = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(and(eq(departments.orgId, orgId), eq(departments.id, node.departmentId)));
  const [grade] = await s.tx
    .select({ id: grades.id, code: grades.code, label: grades.label })
    .from(grades)
    .where(and(eq(grades.orgId, orgId), eq(grades.id, node.gradeId)));
  if (!department || !grade) throw new NotFoundError();
  const designation = node.designationId
    ? ((
        await s.tx
          .select({ id: designations.id, name: designations.name })
          .from(designations)
          .where(and(eq(designations.orgId, orgId), eq(designations.id, node.designationId)))
      )[0] ?? null)
    : null;
  const entity = node.legalEntityId
    ? ((
        await s.tx
          .select({
            id: legalEntities.id,
            code: legalEntities.code,
            name: legalEntities.legalName,
          })
          .from(legalEntities)
          .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.id, node.legalEntityId)))
      )[0] ?? null)
    : null;
  const location = node.locationId
    ? ((
        await s.tx
          .select({ id: locations.id, name: locations.name })
          .from(locations)
          .where(and(eq(locations.orgId, orgId), eq(locations.id, node.locationId)))
      )[0] ?? null)
    : null;
  const costCentre = node.costCentreId
    ? ((
        await s.tx
          .select({ id: costCentres.id, code: costCentres.code })
          .from(costCentres)
          .where(and(eq(costCentres.orgId, orgId), eq(costCentres.id, node.costCentreId)))
      )[0] ?? null)
    : null;

  const canSeePeople = (n: PositionNode) =>
    s.allows(positionsResource, p['org.person.read'], {
      orgId,
      departmentId: n.departmentId,
      legalEntityId: n.legalEntityId,
    });
  const describe = async (n: PositionNode) => ({
    positionId: n.positionId,
    title: n.title,
    holderName: n.holder && (await canSeePeople(n)) ? n.holder.fullName : null,
  });
  const line = node.reportsToPositionId ? index.get(node.reportsToPositionId) : undefined;
  const acting = managerOfNode(index, node.positionId).manager;

  const [left] = await s.tx
    .select({ endDate: employments.endDate, continuedBy: employments.continuedByEmploymentId })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, orgId),
        eq(employments.positionId, positionId),
        lte(employments.endDate, date),
      ),
    )
    .orderBy(desc(employments.endDate))
    .limit(1);

  // A closed row that names a live one is a person who moved on from this seat (WP-55), not one who
  // left. `moveSeat` ends it the day before the move, so the move took effect the day after its end.
  // (The live row's own start is the person's latest move, which may be a later seat.)
  const endedOn = left?.endDate ?? null;
  const moved = endedOn !== null && left?.continuedBy != null;

  const { current } = await getJobDescription(s, positionId);
  return {
    positionId,
    code: node.code,
    asOf: date,
    title: node.title,
    designation,
    department,
    grade,
    legalEntity: entity,
    location,
    costCentre,
    reportsTo: line ? await describe(line) : null,
    actingManager: acting ? await describe(acting) : null,
    jobDescription: current
      ? {
          summary: current.summary,
          responsibilities: current.responsibilities,
          requirements: current.requirements,
          version: current.version,
        }
      : null,
    kind: endedOn ? 'replacement' : 'new_seat',
    // A replacement always carries exactly one of the two dates.
    previousHolderLeftOn: endedOn && !moved ? endedOn : null,
    previousHolderMovedOn: endedOn && moved ? dayAfter(endedOn) : null,
  };
}

// ── headcount ────────────────────────────────────────────────────────────────────────────────────

export interface HeadcountData {
  asOf: string;
  plan: HeadcountPlan;
  departments: { id: string; name: string }[];
  grades: { id: string; code: string; label: string }[];
}

/** Approved, filled and open seats by department and grade on a date, within the viewer's scope. */
export async function headcountAsOf(
  s: ScopedSession,
  options: { asOf?: string } = {},
): Promise<HeadcountData> {
  const orgId = s.actor.orgId;
  const asOf = options.asOf ?? (await orgToday(s.tx, orgId));
  const scope = await s.where(positionsResource, p['org.position.read']);
  const seats = await loadNodes(s.tx, orgId, asOf, scope);
  const withSeats = new Set(seats.map((node) => node.departmentId));
  const deptList = (await departmentList(s)).filter((d) => withSeats.has(d.id));
  const gradeList = await gradeRanks(s);
  const plan = aggregateHeadcount(
    seats.map((node) => ({
      departmentId: node.departmentId,
      gradeId: node.gradeId,
      status: node.status,
      held: node.holder !== null,
    })),
    { departments: deptList.map((d) => d.id), grades: gradeList.map((g) => g.id) },
  );
  return {
    asOf,
    plan,
    departments: deptList.map(({ id, name }) => ({ id, name })),
    grades: gradeList.map(({ id, code, label }) => ({ id, code, label })),
  };
}
