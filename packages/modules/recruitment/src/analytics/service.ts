import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { and, asc, desc, eq, isNull, sql } from '@solarhr/db/orm';
import {
  applicationPipeline,
  applications,
  departments,
  legalEntities,
  locations,
  requisitionCosts,
  requisitions,
  users,
} from '@solarhr/db';
import { recruitmentPermissions as p } from '../permissions';
import { analyticsResource, applicationsResource } from '../resources';
import { sessionToday } from '../util';
import { anyOf, filterSql, loadFacts, visibleRequisitions, type RequisitionFilter } from './load';
import { COST_KINDS, type CostKind } from './pure/cost';
import type { Period } from './pure/model';
import {
  buildReport,
  LIST_PAGE_SIZE,
  listOf,
  summarize,
  type ApplicationPick,
  type HiringReport,
  type HiringSummary,
  type ListPage,
  type ListRows,
  type ReportList,
} from './pure/report';

/* Hiring analytics (REC-14): the figures, the filter choices and the hiring costs. */

export type AnalyticsFilter = RequisitionFilter & Period;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (value: string) =>
  ISO_DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

/** Every figure and the ids behind each, for what this viewer may see. Stays on the server. */
export async function hiringReport(
  s: ScopedSession,
  filter: AnalyticsFilter,
): Promise<HiringReport> {
  if (!isDate(filter.from) || !isDate(filter.to) || filter.from > filter.to) {
    throw new ValidationError('errors.analytics.badPeriod');
  }
  const period = { from: filter.from, to: filter.to };
  return buildReport(await loadFacts(s, filter, period), period);
}

/** The figures of the screen: what the browser is sent. */
export async function hiringFigures(
  s: ScopedSession,
  filter: AnalyticsFilter,
): Promise<HiringSummary> {
  return summarize(await hiringReport(s, filter));
}

/**
 * The words of some rows of a list. Names are read here, for these rows only, and only from
 * applications the viewer may read; no phone number or e-mail address is ever selected.
 */
export async function listRows(
  s: ScopedSession,
  report: HiringReport,
  list: ReportList,
): Promise<ListRows> {
  const requisition = (id: string) => report.requisitions[id]!;
  if (list.type === 'requisitions') {
    return {
      type: 'requisitions',
      rows: list.rows.map((r) => ({
        requisitionId: r.requisitionId,
        number: requisition(r.requisitionId).number,
        title: requisition(r.requisitionId).title,
        approvedOn: r.approvedOn,
        endedOn: r.endedOn,
        heldDays: r.heldDays,
        days: r.days,
      })),
    };
  }
  if (list.type === 'costs') {
    return {
      type: 'costs',
      rows: list.rows.map((r) => ({
        requisitionId: r.requisitionId,
        number: requisition(r.requisitionId).number,
        title: requisition(r.requisitionId).title,
        filledOn: r.filledOn,
        costPaise: r.costPaise,
      })),
    };
  }
  return { type: 'applications', rows: await applicationRows(s, report, list.rows) };
}

async function applicationRows(s: ScopedSession, report: HiringReport, picks: ApplicationPick[]) {
  const ids = [...new Set(picks.map((p) => p.applicationId))];
  const people = ids.length
    ? await s.tx
        .select({
          id: applications.id,
          orgId: applications.orgId,
          departmentId: applications.departmentId,
          legalEntityId: applications.legalEntityId,
          fullName: applications.fullName,
          candidateId: applicationPipeline.candidateId,
        })
        .from(applications)
        .leftJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
        .where(anyOf(applications.id, ids))
    : [];
  const read = p['recruitment.application.read'];
  const readable = new Map<string, { name: string; candidateId: string | null }>();
  for (const person of people) {
    // In memory: no query per row (the session reads its subjects once).
    if (await s.allows(applicationsResource, read, person)) {
      readable.set(person.id, { name: person.fullName, candidateId: person.candidateId });
    }
  }
  return picks.map(({ applicationId, days, decision }) => {
    const a = report.applications[applicationId]!;
    return {
      key: decision ? `${applicationId}:${decision.versionNo}` : applicationId,
      applicationId,
      number: a.number,
      name: readable.get(applicationId)?.name ?? null,
      candidateId: readable.get(applicationId)?.candidateId ?? null,
      requisition: report.requisitions[a.requisitionId]!.number,
      source: a.source,
      receivedOn: a.receivedOn,
      stage: a.stage,
      // For a list of decisions, the row is that decision, not where the offer stands now.
      offer: decision?.outcome ?? a.offer,
      decidedOn: decision?.on ?? null,
      joinedOn: a.joinedOn,
      days,
    };
  });
}

/** One page of the rows behind a figure; empty when the filters leave that figure nothing. */
export async function hiringList(
  s: ScopedSession,
  filter: AnalyticsFilter,
  pick: string,
  page: number,
): Promise<ListPage> {
  const report = await hiringReport(s, filter);
  const list = listOf(report, pick) ?? { type: 'applications' as const, rows: [] };
  const from = (page - 1) * LIST_PAGE_SIZE;
  const shown = { ...list, rows: list.rows.slice(from, from + LIST_PAGE_SIZE) } as ReportList;
  return {
    ...(await listRows(s, report, shown)),
    total: list.rows.length,
    page,
    pageSize: LIST_PAGE_SIZE,
  };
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
