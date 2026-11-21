import { and, desc, eq, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  applicationPipeline,
  applications,
  candidates,
  departments,
  grades,
  hiringDecisions,
  jobOpenings,
  legalEntities,
  locations,
  openingStages,
  orgs,
  positions,
  positionVersions,
  requisitions,
  users,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  defineResource,
  hasPermission,
  NotFoundError,
  ScopedSession,
  systemActor,
  getFieldCipher,
} from '@solarhr/core';
import { offers } from '@solarhr/db';
import { offersPermissions as p } from './permissions';

/*
 * Loaders shared by the services: who the application is, where the seat is, what the grade and
 * budget are. Scope is applied through the offers resources, so an application outside the
 * viewer's department or entity is "not found", never "forbidden".
 */

const rw = (read: string, write: string) => ({
  read,
  create: write,
  update: write,
  delete: write,
});

/** Offers are scoped by the application's department and legal entity (copied onto the offer). */
export const offersResource = defineResource({
  type: 'offers.offer',
  table: offers,
  permissions: rw(p['offers.offer.read'], p['offers.offer.manage']),
  scope: { entity: offers.legalEntityId, department: offers.departmentId },
});

/** The same applications table, read for the offer screens (scope of the application). */
export const applicationsOfferResource = defineResource({
  type: 'recruitment.application',
  table: applications,
  permissions: rw(p['offers.offer.read'], p['offers.offer.manage']),
  scope: { entity: applications.legalEntityId, department: applications.departmentId },
});

/** A system session on the same transaction, for what a person's permissions do not cover. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId, s.actor.request), getFieldCipher());

export function requireStaff(s: ScopedSession): string {
  if (s.actor.userType !== 'staff' || !s.actor.userId) throw new AccessDeniedError();
  return s.actor.userId;
}

export function requirePermission(s: ScopedSession, permission: string): void {
  if (!hasPermission(s.actor, permission)) throw new AccessDeniedError();
}

/** The organisation's date in its own time zone: the only "today" the services use. */
export async function orgToday(
  ex: Executor,
  orgId: string,
  at: Date = new Date(),
): Promise<string> {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata', at);
}

export const sessionToday = (s: ScopedSession) => orgToday(s.tx, s.actor.orgId);

export interface ApplicationFacts {
  applicationId: string;
  applicationNumber: string;
  candidateId: string;
  candidateUserId: string | null;
  candidateName: string;
  openingId: string;
  openingTitle: string;
  requisitionId: string;
  positionId: string;
  departmentId: string;
  legalEntityId: string | null;
  stageKind: string;
  stageName: string;
  budget: { minPaise: bigint; maxPaise: bigint };
  requisitionLocationId: string | null;
  openingLocationId: string | null;
  targetJoinDate: string;
}

/**
 * The application as the offer screens see it, if it is in the actor's scope for `permission`
 * (a missing permission raises AccessDenied; a row out of scope is "not found").
 */
export async function loadApplication(
  s: ScopedSession,
  applicationId: string,
  permission: string,
): Promise<ApplicationFacts> {
  const scope = await s.where(applicationsOfferResource, permission);
  const [row] = await s.tx
    .select({
      a: applications,
      candidateId: applicationPipeline.candidateId,
      stageKind: openingStages.kind,
      stageName: openingStages.name,
      title: jobOpenings.publicTitle,
      positionId: jobOpenings.positionId,
      openingLocationId: jobOpenings.locationId,
      requisition: requisitions,
    })
    .from(applications)
    .innerJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
    .innerJoin(openingStages, eq(openingStages.id, applicationPipeline.stageId))
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .innerJoin(requisitions, eq(requisitions.id, applications.requisitionId))
    .where(and(scope, eq(applications.id, applicationId)));
  if (!row) throw new NotFoundError();
  return {
    applicationId: row.a.id,
    applicationNumber: row.a.number,
    candidateId: row.candidateId,
    candidateUserId: row.a.candidateUserId,
    candidateName: row.a.fullName,
    openingId: row.a.openingId,
    openingTitle: row.title,
    requisitionId: row.a.requisitionId,
    positionId: row.positionId,
    departmentId: row.a.departmentId,
    legalEntityId: row.a.legalEntityId,
    stageKind: row.stageKind,
    stageName: row.stageName,
    budget: { minPaise: row.requisition.budgetMinPaise, maxPaise: row.requisition.budgetMaxPaise },
    requisitionLocationId: row.requisition.locationId,
    openingLocationId: row.openingLocationId,
    targetJoinDate: row.requisition.targetJoinDate,
  };
}

/** The application of an offer for code that has already decided who may see it (jobs, hooks). */
export async function loadApplicationUnscoped(
  ex: Executor,
  orgId: string,
  applicationId: string,
): Promise<ApplicationFacts> {
  const [row] = await ex
    .select({
      a: applications,
      candidateId: applicationPipeline.candidateId,
      stageKind: openingStages.kind,
      stageName: openingStages.name,
      title: jobOpenings.publicTitle,
      positionId: jobOpenings.positionId,
      openingLocationId: jobOpenings.locationId,
      requisition: requisitions,
    })
    .from(applications)
    .innerJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
    .innerJoin(openingStages, eq(openingStages.id, applicationPipeline.stageId))
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .innerJoin(requisitions, eq(requisitions.id, applications.requisitionId))
    .where(and(eq(applications.orgId, orgId), eq(applications.id, applicationId)));
  if (!row) throw new NotFoundError();
  return {
    applicationId: row.a.id,
    applicationNumber: row.a.number,
    candidateId: row.candidateId,
    candidateUserId: row.a.candidateUserId,
    candidateName: row.a.fullName,
    openingId: row.a.openingId,
    openingTitle: row.title,
    requisitionId: row.a.requisitionId,
    positionId: row.positionId,
    departmentId: row.a.departmentId,
    legalEntityId: row.a.legalEntityId,
    stageKind: row.stageKind,
    stageName: row.stageName,
    budget: { minPaise: row.requisition.budgetMinPaise, maxPaise: row.requisition.budgetMaxPaise },
    requisitionLocationId: row.requisition.locationId,
    openingLocationId: row.openingLocationId,
    targetJoinDate: row.requisition.targetJoinDate,
  };
}

export interface SeatFacts {
  positionId: string;
  positionCode: string;
  title: string;
  departmentId: string;
  departmentName: string;
  legalEntityId: string | null;
  locationId: string | null;
  gradeId: string;
  gradeCode: string;
  gradeLabel: string;
  gradeRank: number;
}

/**
 * The seat as it stands on a date: title, department, grade and place come from the position
 * version in force (or the latest one when the date is before the first, so a planned seat still
 * reads). The grade here is the seat's, which gives the default structure.
 */
export async function loadSeat(
  ex: Executor,
  orgId: string,
  positionId: string,
  asOf: string,
): Promise<SeatFacts> {
  const base = ex
    .select({
      code: positions.code,
      title: positionVersions.title,
      departmentId: positionVersions.departmentId,
      departmentName: departments.name,
      legalEntityId: positionVersions.legalEntityId,
      locationId: positionVersions.locationId,
      gradeId: grades.id,
      gradeCode: grades.code,
      gradeLabel: grades.label,
      gradeRank: grades.rank,
    })
    .from(positionVersions)
    .innerJoin(positions, eq(positions.id, positionVersions.positionId))
    .innerJoin(grades, eq(grades.id, positionVersions.gradeId))
    .innerJoin(departments, eq(departments.id, positionVersions.departmentId));
  const inForce = await base.where(
    and(
      eq(positionVersions.orgId, orgId),
      eq(positionVersions.positionId, positionId),
      lte(positionVersions.effectiveFrom, asOf),
      or(isNull(positionVersions.effectiveTo), sql`${positionVersions.effectiveTo} >= ${asOf}`),
    ),
  );
  const [row] =
    inForce.length > 0
      ? inForce
      : await base
          .where(
            and(eq(positionVersions.orgId, orgId), eq(positionVersions.positionId, positionId)),
          )
          .orderBy(desc(positionVersions.effectiveFrom))
          .limit(1);
  if (!row) throw new NotFoundError();
  return {
    positionId,
    positionCode: row.code,
    title: row.title,
    departmentId: row.departmentId,
    departmentName: row.departmentName,
    legalEntityId: row.legalEntityId,
    locationId: row.locationId,
    gradeId: row.gradeId,
    gradeCode: row.gradeCode,
    gradeLabel: row.gradeLabel,
    gradeRank: row.gradeRank,
  };
}

export interface LocationOption {
  id: string;
  name: string;
  city: string;
  stateCode: string;
}

/** Active locations of a legal entity (where the person can be asked to join). */
export async function listLocations(
  ex: Executor,
  orgId: string,
  legalEntityId: string | null,
): Promise<LocationOption[]> {
  const rows = await ex
    .select({
      id: locations.id,
      name: locations.name,
      city: locations.city,
      stateCode: locations.stateCode,
    })
    .from(locations)
    .where(
      and(
        eq(locations.orgId, orgId),
        eq(locations.active, true),
        legalEntityId ? eq(locations.legalEntityId, legalEntityId) : undefined,
      ),
    )
    .orderBy(locations.name);
  return rows;
}

export async function locationById(
  ex: Executor,
  orgId: string,
  id: string | null,
): Promise<LocationOption | null> {
  if (!id) return null;
  const [row] = await ex
    .select({
      id: locations.id,
      name: locations.name,
      city: locations.city,
      stateCode: locations.stateCode,
    })
    .from(locations)
    .where(and(eq(locations.orgId, orgId), eq(locations.id, id)));
  return row ?? null;
}

/** The state of the legal entity, the fallback work state when a location is not chosen. */
export async function entityState(
  ex: Executor,
  orgId: string,
  legalEntityId: string | null,
): Promise<string | null> {
  if (!legalEntityId) return null;
  const [row] = await ex
    .select({ stateCode: legalEntities.stateCode })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.id, legalEntityId)));
  return row?.stateCode ?? null;
}

/** True when the application has an approved "hire" decision. */
export async function hasApprovedHire(
  ex: Executor,
  orgId: string,
  applicationId: string,
): Promise<boolean> {
  const [row] = await ex
    .select({ id: hiringDecisions.id })
    .from(hiringDecisions)
    .where(
      and(
        eq(hiringDecisions.orgId, orgId),
        eq(hiringDecisions.applicationId, applicationId),
        eq(hiringDecisions.decision, 'hire'),
        eq(hiringDecisions.status, 'approved'),
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function userNames(
  ex: Executor,
  orgId: string,
  ids: readonly (string | null | undefined)[],
): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) return new Map();
  const rows = await ex
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        eq(users.orgId, orgId),
        sql`${users.id} in (${sql.join(
          unique.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
      ),
    );
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function candidateRow(ex: Executor, orgId: string, candidateId: string) {
  const [row] = await ex
    .select()
    .from(candidates)
    .where(and(eq(candidates.orgId, orgId), eq(candidates.id, candidateId)));
  return row ?? null;
}
