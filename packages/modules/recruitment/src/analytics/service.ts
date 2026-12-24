import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { and, asc, desc, eq, isNull, sql } from '@solarhr/db/orm';
import {
  departments,
  legalEntities,
  locations,
  requisitionCosts,
  requisitions,
  users,
} from '@solarhr/db';
import { recruitmentPermissions as p } from '../permissions';
import { analyticsResource } from '../resources';
import { sessionToday } from '../util';
import { filterSql, loadFacts, visibleRequisitions, type RequisitionFilter } from './load';
import { COST_KINDS, type CostKind } from './pure/cost';
import type { Period } from './pure/model';
import { buildReport, type HiringReport } from './pure/report';

/* Hiring analytics (REC-14): the figures, the filter choices and the hiring costs. */

export type AnalyticsFilter = RequisitionFilter & Period;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (value: string) =>
  ISO_DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

/** Every figure of the screen and the ids behind each, for what this viewer may see. */
export async function hiringReport(
  s: ScopedSession,
  filter: AnalyticsFilter,
): Promise<HiringReport> {
  if (!isDate(filter.from) || !isDate(filter.to) || filter.from > filter.to) {
    throw new ValidationError('errors.analytics.badPeriod');
  }
  return buildReport(await loadFacts(s, filter), { from: filter.from, to: filter.to });
}

export interface Choice {
  id: string;
  name: string;
}

export interface AnalyticsOptions {
  departments: Choice[];
  locations: Choice[];
  legalEntities: Choice[];
  recruiters: Choice[];
  requisitions: Choice[];
}

/** What the filters offer: only what appears on a requisition the viewer may see. */
export async function analyticsOptions(s: ScopedSession): Promise<AnalyticsOptions> {
  const rows = await s.tx
    .select({
      id: requisitions.id,
      number: requisitions.number,
      title: requisitions.title,
      departmentId: requisitions.departmentId,
      department: departments.name,
      locationId: requisitions.locationId,
      location: locations.name,
      legalEntityId: requisitions.legalEntityId,
      legalEntity: legalEntities.legalName,
      recruiterId: requisitions.recruiterUserId,
      recruiter: users.name,
    })
    .from(requisitions)
    .innerJoin(departments, eq(departments.id, requisitions.departmentId))
    .leftJoin(locations, eq(locations.id, requisitions.locationId))
    .leftJoin(legalEntities, eq(legalEntities.id, requisitions.legalEntityId))
    .leftJoin(users, eq(users.id, requisitions.recruiterUserId))
    .where(await visibleRequisitions(s))
    .orderBy(asc(requisitions.number));
  const choices = (pick: (r: (typeof rows)[number]) => [string | null, string | null]) => {
    const seen = new Map<string, string>();
    for (const row of rows) {
      const [id, name] = pick(row);
      if (id && name) seen.set(id, name);
    }
    return [...seen]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  };
  return {
    departments: choices((r) => [r.departmentId, r.department]),
    locations: choices((r) => [r.locationId, r.location]),
    legalEntities: choices((r) => [r.legalEntityId, r.legalEntity]),
    recruiters: choices((r) => [r.recruiterId, r.recruiter]),
    requisitions: rows.map((r) => ({ id: r.id, name: `${r.number} · ${r.title}` })),
  };
}

// ------------------------------------------------------------------------------------------ costs

export interface CostEntry {
  id: string;
  requisitionId: string;
  requisitionNumber: string;
  requisitionTitle: string;
  kind: string;
  amountPaise: string;
  incurredOn: string;
  note: string | null;
  voided: boolean;
  voidReason: string | null;
}

/** The cost entries of the requisitions the viewer may see (voided ones included, marked). */
export async function listCosts(
  s: ScopedSession,
  filter: RequisitionFilter = {},
): Promise<CostEntry[]> {
  const rows = await s.tx
    .select({
      cost: requisitionCosts,
      number: requisitions.number,
      title: requisitions.title,
    })
    .from(requisitionCosts)
    .innerJoin(requisitions, eq(requisitions.id, requisitionCosts.requisitionId))
    .where(and(await visibleRequisitions(s), filterSql(filter)))
    .orderBy(desc(requisitionCosts.incurredOn), desc(requisitionCosts.createdAt));
  return rows.map(({ cost, number, title }) => ({
    id: cost.id,
    requisitionId: cost.requisitionId,
    requisitionNumber: number,
    requisitionTitle: title,
    kind: cost.kind,
    amountPaise: cost.amountPaise.toString(),
    incurredOn: cost.incurredOn,
    note: cost.note,
    voided: cost.voidedAt !== null,
    voidReason: cost.voidReason,
  }));
}

/** The requisition a cost may be recorded on: seen by the viewer and in their cost scope. */
async function costRequisition(s: ScopedSession, requisitionId: string) {
  const [row] = await s.tx
    .select({ id: requisitions.id, number: requisitions.number })
    .from(requisitions)
    .where(
      and(
        await s.where(analyticsResource, p['recruitment.cost.manage']),
        await visibleRequisitions(s),
        eq(requisitions.id, requisitionId),
      ),
    );
  if (!row) throw new NotFoundError();
  return row;
}

export interface NewCost {
  requisitionId: string;
  kind: CostKind;
  /** Integer paise, as a string. */
  amountPaise: string;
  incurredOn: string;
  note?: string | null | undefined;
}

export async function recordCost(s: ScopedSession, input: NewCost): Promise<{ id: string }> {
  if (!COST_KINDS.includes(input.kind)) throw new ValidationError('errors.analytics.badKind');
  if (!/^[1-9]\d{0,14}$/.test(input.amountPaise)) {
    throw new ValidationError('errors.analytics.badAmount');
  }
  if (!isDate(input.incurredOn) || input.incurredOn > (await sessionToday(s))) {
    throw new ValidationError('errors.analytics.badDate');
  }
  const requisition = await costRequisition(s, input.requisitionId);
  const note = input.note?.trim() || null;
  const [row] = await s.tx
    .insert(requisitionCosts)
    .values({
      orgId: s.actor.orgId,
      requisitionId: requisition.id,
      kind: input.kind,
      amountPaise: BigInt(input.amountPaise),
      incurredOn: input.incurredOn,
      note,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: requisitionCosts.id });
  await s.audit({
    action: 'recruitment.cost.record',
    entityType: 'recruitment.requisition_cost',
    entityId: row!.id,
    after: {
      requisitionId: requisition.id,
      kind: input.kind,
      amountPaise: input.amountPaise,
      incurredOn: input.incurredOn,
    },
    metadata: { requisitionNumber: requisition.number },
  });
  return { id: row!.id };
}

/** Takes a wrong entry out of the figures. It stays on record with the reason. */
export async function voidCost(
  s: ScopedSession,
  input: { id: string; reason: string },
): Promise<void> {
  const reason = input.reason.trim();
  if (reason.length < 3) throw new ValidationError('errors.analytics.reasonRequired');
  const [cost] = await s.tx
    .select({ requisitionId: requisitionCosts.requisitionId })
    .from(requisitionCosts)
    .where(eq(requisitionCosts.id, input.id));
  if (!cost) throw new NotFoundError();
  const requisition = await costRequisition(s, cost.requisitionId);
  const [voided] = await s.tx
    .update(requisitionCosts)
    .set({
      voidedAt: sql`now()`,
      voidedBy: s.actor.userId,
      voidReason: reason,
      updatedBy: s.actor.userId,
    })
    .where(and(eq(requisitionCosts.id, input.id), isNull(requisitionCosts.voidedAt)))
    .returning({ id: requisitionCosts.id });
  if (!voided) throw new ConflictError('errors.analytics.alreadyVoided');
  await s.audit({
    action: 'recruitment.cost.void',
    entityType: 'recruitment.requisition_cost',
    entityId: input.id,
    metadata: { requisitionNumber: requisition.number, reason },
  });
}
