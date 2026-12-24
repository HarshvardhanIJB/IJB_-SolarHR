import { businessDate, hasPermission, type ScopedSession } from '@solarhr/core';
import { and, asc, eq, inArray, isNull, ne, or, sql, type SQL } from '@solarhr/db/orm';
import {
  applicationPipeline,
  applications,
  applicationStageEvents,
  auditLog,
  departments,
  interviews,
  joinings,
  offers,
  offerVersions,
  orgs,
  requisitionCosts,
  requisitions,
  sourceTypes,
} from '@solarhr/db';
import { recruitmentPermissions as p } from '../permissions';
import { analyticsResource, applicationsResource } from '../resources';
import type { HoldSpan, StageStep } from './pure/model';
import type { ReportFacts } from './pure/report';

/*
 * The facts behind the hiring figures, read in a fixed number of queries whatever the number of
 * requisitions and applications. Which requisitions a viewer sees is decided here, once, and every
 * other row is read only for those.
 */

export interface RequisitionFilter {
  departmentId?: string | undefined;
  locationId?: string | undefined;
  legalEntityId?: string | undefined;
  recruiterUserId?: string | undefined;
  requisitionId?: string | undefined;
}

/**
 * The requisitions the viewer may see figures for: with `analytics.read`, those they manage, recruit
 * for or raised; with `analytics.read_all`, every one in that permission's scope.
 */
export async function visibleRequisitions(s: ScopedSession): Promise<SQL> {
  const read = await s.where(analyticsResource, p['recruitment.analytics.read']);
  const me = s.actor.userId;
  const own = and(
    read,
    me
      ? or(
          eq(requisitions.hiringManagerUserId, me),
          eq(requisitions.recruiterUserId, me),
          eq(requisitions.createdBy, me),
        )
      : sql`false`,
  )!;
  const all = p['recruitment.analytics.read_all'];
  if (!hasPermission(s.actor, all)) return own;
  return or(await s.where(analyticsResource, all), own)!;
}

export function filterSql(filter: RequisitionFilter): SQL | undefined {
  return and(
    filter.departmentId ? eq(requisitions.departmentId, filter.departmentId) : undefined,
    filter.locationId ? eq(requisitions.locationId, filter.locationId) : undefined,
    filter.legalEntityId ? eq(requisitions.legalEntityId, filter.legalEntityId) : undefined,
    filter.recruiterUserId ? eq(requisitions.recruiterUserId, filter.recruiterUserId) : undefined,
    filter.requisitionId ? eq(requisitions.id, filter.requisitionId) : undefined,
  );
}

export async function loadFacts(s: ScopedSession, filter: RequisitionFilter): Promise<ReportFacts> {
  const visible = await visibleRequisitions(s);
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  const zone = org?.timezone ?? 'Asia/Kolkata';
  const day = (at: Date | string) => businessDate(zone, new Date(at));
  const dayOrNull = (at: Date | string | null) => (at === null ? null : day(at));

  const reqRows = await s.tx
    .select({
      id: requisitions.id,
      number: requisitions.number,
      title: requisitions.title,
      state: requisitions.state,
      decidedAt: requisitions.decidedAt,
      departmentId: requisitions.departmentId,
      department: departments.name,
    })
    .from(requisitions)
    .innerJoin(departments, eq(departments.id, requisitions.departmentId))
    .where(and(visible, filterSql(filter)))
    .orderBy(asc(requisitions.number));
  const ids = reqRows.map((r) => r.id);
  if (ids.length === 0) return { requisitions: [], applications: [], costs: [] };
  const inScope = inArray(applications.requisitionId, ids);

  const appRows = await s.tx
    .select({
      id: applications.id,
      orgId: applications.orgId,
      departmentId: applications.departmentId,
      legalEntityId: applications.legalEntityId,
      number: applications.number,
      requisitionId: applications.requisitionId,
      fullName: applications.fullName,
      sourceId: applications.sourceTypeId,
      source: sourceTypes.name,
      submittedAt: applications.submittedAt,
      candidateId: applicationPipeline.candidateId,
    })
    .from(applications)
    .innerJoin(sourceTypes, eq(sourceTypes.id, applications.sourceTypeId))
    .leftJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
    .where(inScope)
    .orderBy(asc(applications.number));

  const events = await s.tx
    .select({
      applicationId: applicationStageEvents.applicationId,
      kind: applicationStageEvents.toKind,
      at: applicationStageEvents.createdAt,
    })
    .from(applicationStageEvents)
    .innerJoin(applications, eq(applications.id, applicationStageEvents.applicationId))
    .where(inScope)
    .orderBy(asc(applicationStageEvents.createdAt), asc(applicationStageEvents.id));

  const firstInterviews = await s.tx
    .select({
      applicationId: interviews.applicationId,
      at: sql<Date>`min(${interviews.startsAt})`.mapWith(interviews.startsAt),
    })
    .from(interviews)
    .innerJoin(applications, eq(applications.id, interviews.applicationId))
    .where(and(inScope, ne(interviews.status, 'cancelled')))
    .groupBy(interviews.applicationId);

  const offerRows = await s.tx
    .select({
      applicationId: offers.applicationId,
      state: offers.state,
      acceptedVersionId: offers.acceptedVersionId,
      respondedAt: offers.respondedAt,
      validUntil: offerVersions.validUntil,
      // The first time it went to the candidate, whichever version that was.
      firstSentAt: sql<string | null>`coalesce((select min(v.sent_at) from offer_versions v
        where v.offer_id = "offers"."id"), "offers"."sent_at")`,
      withdrawnAt: sql<string | null>`(select max(e.created_at) from offer_events e
        where e.offer_id = "offers"."id" and e.kind = 'withdrawn')`,
      expired: sql<boolean>`exists (select 1 from offer_events e
        where e.offer_id = "offers"."id" and e.version_id = "offer_versions"."id"
          and e.kind = 'expired')`,
    })
    .from(offers)
    .leftJoin(
      offerVersions,
      and(
        eq(offerVersions.offerId, offers.id),
        eq(offerVersions.versionNo, offers.currentVersionNo),
      ),
    )
    .where(inArray(offers.requisitionId, ids));

  const joinRows = await s.tx
    .select({
      applicationId: joinings.applicationId,
      status: joinings.status,
      joiningDate: joinings.joiningDate,
    })
    .from(joinings)
    .innerJoin(applications, eq(applications.id, joinings.applicationId))
    .where(inScope);

  // When a requisition was put on hold and taken off it: only the audit trail records that.
  const holdRows = await s.tx
    .select({
      requisitionId: auditLog.entityId,
      action: auditLog.action,
      at: auditLog.occurredAt,
    })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, s.actor.orgId),
        eq(auditLog.entityType, 'recruitment.requisition'),
        inArray(auditLog.action, [
          'recruitment.requisition.hold',
          'recruitment.requisition.resume',
        ]),
        inArray(auditLog.entityId, ids),
      ),
    )
    .orderBy(asc(auditLog.seq));

  const costRows = await s.tx
    .select({
      requisitionId: requisitionCosts.requisitionId,
      kind: requisitionCosts.kind,
      amountPaise: requisitionCosts.amountPaise,
    })
    .from(requisitionCosts)
    .where(and(inArray(requisitionCosts.requisitionId, ids), isNull(requisitionCosts.voidedAt)));

  const holds = new Map<string, HoldSpan[]>();
  for (const row of holdRows) {
    const spans = holds.get(row.requisitionId) ?? [];
    holds.set(row.requisitionId, spans);
    const open = spans.at(-1)?.to === null ? spans.at(-1)! : null;
    if (row.action.endsWith('.hold')) {
      if (!open) spans.push({ from: day(row.at), to: null });
    } else if (open) open.to = day(row.at);
  }

  const steps = new Map<string, StageStep[]>();
  for (const [index, row] of events.entries()) {
    const list = steps.get(row.applicationId) ?? [];
    steps.set(row.applicationId, list);
    // The rows are already in order: the position keeps moves of one instant in that order.
    list.push({ kind: row.kind, on: day(row.at), at: index });
  }

  const interviewed = new Map(firstInterviews.map((r) => [r.applicationId, day(r.at)]));
  const offered = new Map(offerRows.map((r) => [r.applicationId, r]));
  const joined = new Map(joinRows.map((r) => [r.applicationId, r]));

  const applicationFacts: ReportFacts['applications'] = [];
  for (const a of appRows) {
    // Scope check in memory: no query per row (the session reads its subjects once).
    const readable = await s.allows(applicationsResource, p['recruitment.application.read'], a);
    const offer = offered.get(a.id);
    const joining = joined.get(a.id);
    applicationFacts.push({
      id: a.id,
      requisitionId: a.requisitionId,
      sourceId: a.sourceId,
      receivedOn: day(a.submittedAt),
      steps: steps.get(a.id) ?? [],
      firstInterviewOn: interviewed.get(a.id) ?? null,
      offer: offer
        ? {
            state: offer.state,
            sentOn: dayOrNull(offer.firstSentAt),
            acceptedOn: offer.acceptedVersionId ? dayOrNull(offer.respondedAt) : null,
            declinedOn: offer.state === 'declined' ? dayOrNull(offer.respondedAt) : null,
            // An offer lapses the day its validity ends, however late the sweep notices.
            lapsedOn: offer.state === 'expired' || offer.expired ? offer.validUntil : null,
            withdrawnOn: dayOrNull(offer.withdrawnAt),
          }
        : null,
      joining: joining
        ? {
            joinedOn: joining.status === 'joined' ? joining.joiningDate : null,
            didNotJoin: joining.status === 'did_not_join',
          }
        : null,
      number: a.number,
      name: readable ? a.fullName : null,
      candidateId: readable ? a.candidateId : null,
      source: a.source,
    });
  }

  return {
    requisitions: reqRows.map((r) => ({
      id: r.id,
      number: r.number,
      title: r.title,
      departmentId: r.departmentId,
      department: r.department,
      state: r.state,
      // A rejected requisition also has a decision day, but was never approved.
      approvedOn: r.state === 'rejected' ? null : dayOrNull(r.decidedAt),
      holds: holds.get(r.id) ?? [],
    })),
    applications: applicationFacts,
    costs: costRows,
  };
}
