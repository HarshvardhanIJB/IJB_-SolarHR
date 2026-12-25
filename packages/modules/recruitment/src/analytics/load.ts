import { businessDate, hasPermission, type ScopedSession } from '@solarhr/core';
import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from '@solarhr/db/orm';
import type { AnyPgColumn } from '@solarhr/db/pg-core';
import {
  applications,
  applicationStageEvents,
  auditLog,
  departments,
  interviews,
  joinings,
  offerEvents,
  offers,
  offerVersions,
  orgs,
  requisitionCosts,
  requisitions,
  sourceTypes,
} from '@solarhr/db';
import { recruitmentPermissions as p } from '../permissions';
import { analyticsResource } from '../resources';
import type { HoldSpan, Period, StageStep } from './pure/model';
import { offerFactOf } from './pure/offers';
import type { ReportFacts } from './pure/report';

/*
 * The facts behind the hiring figures, read in a fixed number of queries. Which requisitions a
 * viewer sees is decided here, once, and every other row is read only for those. Only the
 * applications that had something happen in the period are read (and, for a requisition filled in
 * it, its accepted and joined ones), and no name, phone number or e-mail address with them.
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

/** Any id of a list, sent as one parameter however long the list is. */
export const anyOf = (column: AnyPgColumn, ids: readonly string[]) =>
  sql`${column} = any(${sql.param(ids)}::uuid[])`;

/**
 * Applications that can matter to a figure of the period: something of theirs happened in it, or
 * they are an accepted or joined application of a requisition that was filled in it (the earliest
 * one fills the seat, even when it is older than the period).
 */
function mattersIn(period: Period, zone: string): SQL {
  // The period's first instant, and the first instant after it, in the organisation's time zone.
  const start = sql`(${period.from}::date::timestamp at time zone ${zone})`;
  const end = sql`((${period.to}::date + 1)::timestamp at time zone ${zone})`;
  const during = (column: string) =>
    sql`(${sql.raw(column)} >= ${start} and ${sql.raw(column)} < ${end})`;
  const onDay = (column: string) =>
    sql`(${sql.raw(column)} between ${period.from}::date and ${period.to}::date)`;
  const app = sql.raw('"applications"."id"');
  return sql`(
    ${during('"applications"."submitted_at"')}
    or exists (select 1 from application_stage_events e
      where e.application_id = ${app} and ${during('e.created_at')})
    or exists (select 1 from interviews i
      where i.application_id = ${app} and i.status <> 'cancelled' and ${during('i.starts_at')})
    or exists (select 1 from offers o
      where o.application_id = ${app} and (
        ${during('o.responded_at')} or ${during('o.sent_at')}
        or ${onDay('o.did_not_join_on')}
        or exists (select 1 from offer_versions v where v.offer_id = o.id and (
          ${during('v.sent_at')}
          or (${onDay('coalesce(v.extended_until, v.valid_until)')} and exists (select 1 from offer_events x
            where x.offer_id = o.id and x.version_id = v.id and x.kind = 'expired'))))
        or exists (select 1 from offer_events w
          where w.offer_id = o.id and w.kind = 'withdrawn' and ${during('w.created_at')})))
    or exists (select 1 from joinings j
      where j.application_id = ${app} and j.status = 'joined' and ${onDay('j.joining_date')})
    or (
      (exists (select 1 from offers o where o.application_id = ${app}
          and o.accepted_version_id is not null)
        or exists (select 1 from joinings j where j.application_id = ${app}
          and j.status = 'joined'))
      and "applications"."requisition_id" in (
        select a.requisition_id from applications a join offers o on o.application_id = a.id
          where o.accepted_version_id is not null and ${during('o.responded_at')}
        union
        select a.requisition_id from applications a join joinings j on j.application_id = a.id
          where j.status = 'joined' and ${onDay('j.joining_date')}))
  )`;
}

export async function loadFacts(
  s: ScopedSession,
  filter: RequisitionFilter,
  period: Period,
): Promise<ReportFacts> {
  const visible = await visibleRequisitions(s);
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  const zone = org?.timezone ?? 'Asia/Kolkata';
  const day = (at: Date | string) => businessDate(zone, new Date(at));
  const dayOrNull = (at: Date | string | null) => (at === null ? null : day(at));

  const inScope = s.tx
    .select({ id: requisitions.id })
    .from(requisitions)
    .where(and(visible, filterSql(filter)));
  const appRows = await s.tx
    .select({
      id: applications.id,
      number: applications.number,
      requisitionId: applications.requisitionId,
      sourceId: applications.sourceTypeId,
      source: sourceTypes.name,
      submittedAt: applications.submittedAt,
    })
    .from(applications)
    .innerJoin(sourceTypes, eq(sourceTypes.id, applications.sourceTypeId))
    .where(and(inArray(applications.requisitionId, inScope), mattersIn(period, zone)))
    .orderBy(asc(applications.number));
  if (appRows.length === 0) return { requisitions: [], applications: [], costs: [] };
  const ids = appRows.map((a) => a.id);
  const requisitionIds = [...new Set(appRows.map((a) => a.requisitionId))];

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
    .where(anyOf(requisitions.id, requisitionIds))
    .orderBy(asc(requisitions.number));

  const events = await s.tx
    .select({
      applicationId: applicationStageEvents.applicationId,
      kind: applicationStageEvents.toKind,
      at: applicationStageEvents.createdAt,
    })
    .from(applicationStageEvents)
    .where(anyOf(applicationStageEvents.applicationId, ids))
    // Moves of one instant keep the order they were written in.
    .orderBy(asc(applicationStageEvents.createdAt), asc(applicationStageEvents.seq));

  const firstInterviews = await s.tx
    .select({
      applicationId: interviews.applicationId,
      at: sql<Date>`min(${interviews.startsAt})`.mapWith(interviews.startsAt),
    })
    .from(interviews)
    .where(and(anyOf(interviews.applicationId, ids), ne(interviews.status, 'cancelled')))
    .groupBy(interviews.applicationId);

  const offerRows = await s.tx
    .select({
      id: offers.id,
      applicationId: offers.applicationId,
      state: offers.state,
      acceptedVersionId: offers.acceptedVersionId,
      respondedAt: offers.respondedAt,
      sentAt: offers.sentAt,
      didNotJoinOn: offers.didNotJoinOn,
    })
    .from(offers)
    .where(anyOf(offers.applicationId, ids));
  const offerIds = offerRows.map((o) => o.id);

  const sentVersions = await s.tx
    .select({
      id: offerVersions.id,
      offerId: offerVersions.offerId,
      versionNo: offerVersions.versionNo,
      sentAt: offerVersions.sentAt,
      // An extended offer lapses on its new date.
      validUntil: sql<string>`coalesce(${offerVersions.extendedUntil}, ${offerVersions.validUntil})`,
    })
    .from(offerVersions)
    .where(and(anyOf(offerVersions.offerId, offerIds), isNotNull(offerVersions.sentAt)));

  // What the offer's history alone says: which versions expired, and when it was withdrawn.
  const history = await s.tx
    .select({
      offerId: offerEvents.offerId,
      versionId: offerEvents.versionId,
      kind: offerEvents.kind,
      at: offerEvents.createdAt,
    })
    .from(offerEvents)
    .where(
      and(
        anyOf(offerEvents.offerId, offerIds),
        inArray(offerEvents.kind, ['expired', 'withdrawn']),
      ),
    )
    .orderBy(asc(offerEvents.createdAt));

  const joinRows = await s.tx
    .select({
      applicationId: joinings.applicationId,
      status: joinings.status,
      joiningDate: joinings.joiningDate,
    })
    .from(joinings)
    .where(anyOf(joinings.applicationId, ids));

  // When a requisition was put on hold and taken off it: only the audit trail records that, so
  // these days come from the database's clock.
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
        // The audit trail keeps ids as text.
        sql`${auditLog.entityId} = any(${sql.param(requisitionIds)}::text[])`,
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
    .where(
      and(anyOf(requisitionCosts.requisitionId, requisitionIds), isNull(requisitionCosts.voidedAt)),
    );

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
    // The rows are already in order: the position keeps it.
    list.push({ kind: row.kind, on: day(row.at), at: index });
  }

  const versionsOf = new Map<string, typeof sentVersions>();
  for (const version of sentVersions) {
    const list = versionsOf.get(version.offerId) ?? [];
    versionsOf.set(version.offerId, list);
    list.push(version);
  }
  const expiredOf = new Map<string, string[]>();
  const withdrawnOn = new Map<string, string>();
  for (const event of history) {
    if (event.kind === 'withdrawn') withdrawnOn.set(event.offerId, day(event.at));
    else if (event.versionId) {
      const list = expiredOf.get(event.offerId) ?? [];
      expiredOf.set(event.offerId, list);
      list.push(event.versionId);
    }
  }

  const interviewed = new Map(firstInterviews.map((r) => [r.applicationId, day(r.at)]));
  const offered = new Map(
    offerRows.map((offer) => {
      const versions = versionsOf.get(offer.id) ?? [];
      const sends = [...versions.map((v) => v.sentAt!), ...(offer.sentAt ? [offer.sentAt] : [])];
      sends.sort((a, b) => a.getTime() - b.getTime());
      const fact = offerFactOf({
        state: offer.state,
        acceptedVersionId: offer.acceptedVersionId,
        respondedOn: dayOrNull(offer.respondedAt),
        sentOn: dayOrNull(sends[0] ?? null),
        withdrawnOn: withdrawnOn.get(offer.id) ?? null,
        didNotJoinOn: offer.didNotJoinOn,
        versions,
        expiredVersionIds: expiredOf.get(offer.id) ?? [],
      });
      return [offer.applicationId, fact];
    }),
  );
  const joined = new Map(joinRows.map((r) => [r.applicationId, r]));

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
    applications: appRows.map((a) => {
      const joining = joined.get(a.id);
      return {
        id: a.id,
        requisitionId: a.requisitionId,
        sourceId: a.sourceId,
        receivedOn: day(a.submittedAt),
        steps: steps.get(a.id) ?? [],
        firstInterviewOn: interviewed.get(a.id) ?? null,
        offer: offered.get(a.id) ?? null,
        joining: joining
          ? {
              joinedOn: joining.status === 'joined' ? joining.joiningDate : null,
              didNotJoin: joining.status === 'did_not_join',
            }
          : null,
        number: a.number,
        source: a.source,
      };
    }),
    costs: costRows,
  };
}
