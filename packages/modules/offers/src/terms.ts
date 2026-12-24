import { and, eq } from '@solarhr/db/orm';
import {
  applications,
  departments,
  grades,
  locations,
  offerVersions,
  positions,
  salaryStructures,
  salaryStructureVersions,
} from '@solarhr/db';
import { ConflictError, NotFoundError, type ScopedSession } from '@solarhr/core';
import { AUDIT, offersPermissions as p } from './permissions';
import { loadSeat, requirePermission } from './context';
import { openBreakdown } from './compute';
import { loadOfferByApplication, openPay, type OfferRow, type VersionRow } from './views';

/*
 * After acceptance (OFR-07). Joining does not retype the figure: it asks `offerTermsFor` for the
 * agreed terms of an accepted offer and passes the structure version, the annual pay and the joining
 * date straight to compensation's `proposePayAssignment`. Hooks registered here run in the
 * transaction of the acceptance. Nothing in this module sets `hired`.
 */

export interface OfferAccepted {
  offerId: string;
  versionId: string;
  versionNo: number;
  applicationId: string;
  candidateId: string;
  candidateUserId: string | null;
  acceptedAt: string;
}

export type OfferAcceptedHook = (s: ScopedSession, event: OfferAccepted) => Promise<void>;

const hooks: OfferAcceptedHook[] = [];

/** Registers a function to run, in the acceptance's transaction, when a candidate accepts an offer. */
export function registerOfferAcceptedHook(hook: OfferAcceptedHook): void {
  if (!hooks.includes(hook)) hooks.push(hook);
}

export async function runOfferAcceptedHooks(
  s: ScopedSession,
  offer: OfferRow,
  version: VersionRow,
): Promise<void> {
  const event: OfferAccepted = {
    offerId: offer.id,
    versionId: version.id,
    versionNo: version.versionNo,
    applicationId: offer.applicationId,
    candidateId: offer.candidateId,
    candidateUserId: offer.candidateUserId,
    acceptedAt: (offer.respondedAt ?? new Date()).toISOString(),
  };
  for (const hook of hooks) await hook(s, event);
}

export interface OfferTerms {
  offerId: string;
  versionId: string;
  versionNo: number;
  applicationId: string;
  candidateId: string;
  candidateName: string;
  acceptedAt: string;
  seat: { positionId: string; code: string; title: string };
  department: { id: string; name: string };
  legalEntityId: string | null;
  grade: { id: string; code: string; label: string; rank: number };
  location: { id: string; name: string; stateCode: string } | null;
  structure: { versionId: string; code: string; name: string; versionNo: number };
  /** Annual pay in paise, as text: pass it to `proposePayAssignment` as `annualPay`. */
  annualPay: string;
  joiningDate: string;
  probationMonths: number | null;
  noticeDays: number | null;
}

/**
 * The agreed terms of the accepted offer of an application. Needs `offers.terms.read` in scope. It
 * decrypts the pay for machine use (like the payroll input); the read is audited without the amount.
 */
export async function offerTermsFor(s: ScopedSession, applicationId: string): Promise<OfferTerms> {
  requirePermission(s, p['offers.terms.read']);
  const offer = await loadOfferByApplication(s, applicationId, p['offers.terms.read']);
  if (!offer) throw new NotFoundError();
  if (offer.state !== 'accepted' || !offer.acceptedVersionId)
    throw new ConflictError('errors.offers.notAccepted');
  const [version] = await s.tx
    .select()
    .from(offerVersions)
    .where(and(eq(offerVersions.id, offer.acceptedVersionId)));
  if (!version) throw new NotFoundError();
  const orgId = s.actor.orgId;
  const seat = await loadSeat(s.tx, orgId, offer.positionId, version.joiningDate);
  const [pos] = await s.tx
    .select({ code: positions.code })
    .from(positions)
    .where(eq(positions.id, offer.positionId));
  const [grade] = await s.tx
    .select({ id: grades.id, code: grades.code, label: grades.label, rank: grades.rank })
    .from(grades)
    .where(eq(grades.id, offer.gradeId));
  const [department] = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.id, offer.departmentId));
  const [place] = version.locationId
    ? await s.tx
        .select({ id: locations.id, name: locations.name, stateCode: locations.stateCode })
        .from(locations)
        .where(eq(locations.id, version.locationId))
    : [];
  const [structure] = await s.tx
    .select({
      code: salaryStructures.code,
      name: salaryStructures.name,
      versionNo: salaryStructureVersions.versionNo,
    })
    .from(salaryStructureVersions)
    .innerJoin(salaryStructures, eq(salaryStructures.id, salaryStructureVersions.structureId))
    .where(eq(salaryStructureVersions.id, version.structureVersionId));
  const [app] = await s.tx
    .select({ name: applications.fullName })
    .from(applications)
    .where(eq(applications.id, offer.applicationId));
  await s.audit({
    action: 'offers.terms.read',
    entityType: AUDIT.offer,
    entityId: offer.id,
    metadata: { versionNo: version.versionNo },
  });
  if (!grade || !department || !structure) throw new NotFoundError();
  return {
    offerId: offer.id,
    versionId: version.id,
    versionNo: version.versionNo,
    applicationId: offer.applicationId,
    candidateId: offer.candidateId,
    candidateName: app?.name ?? '',
    acceptedAt: (offer.respondedAt ?? offer.updatedAt).toISOString(),
    seat: { positionId: offer.positionId, code: pos?.code ?? seat.positionCode, title: seat.title },
    department,
    legalEntityId: offer.legalEntityId,
    grade,
    location: place ?? null,
    structure: { versionId: version.structureVersionId, ...structure },
    annualPay: (await openPay(orgId, version.annualPayEnc)).toString(),
    joiningDate: version.joiningDate,
    probationMonths: version.probationMonths,
    noticeDays: version.noticeDays,
  };
}

export interface OfferStatutoryCover {
  /** The offered pay falls under the employees' state insurance scheme (the esi rule pack produced a line for it). */
  esi: boolean;
}

/**
 * Which statutory covers apply to the pay of the accepted offer of an application, for joining (no amount
 * leaves this module). ESI applies when the stored breakdown of the accepted version, which the esi rule
 * pack produced for the offered pay on the joining date, carries an ESI line. Same permission, scope and
 * audit as `offerTermsFor`.
 */
export async function offerStatutoryCover(
  s: ScopedSession,
  applicationId: string,
): Promise<OfferStatutoryCover> {
  requirePermission(s, p['offers.terms.read']);
  const offer = await loadOfferByApplication(s, applicationId, p['offers.terms.read']);
  if (!offer) throw new NotFoundError();
  if (offer.state !== 'accepted' || !offer.acceptedVersionId)
    throw new ConflictError('errors.offers.notAccepted');
  const [version] = await s.tx
    .select({ enc: offerVersions.breakdownEnc, versionNo: offerVersions.versionNo })
    .from(offerVersions)
    .where(and(eq(offerVersions.id, offer.acceptedVersionId)));
  if (!version) throw new NotFoundError();
  const stored = await openBreakdown(s.actor.orgId, version.enc);
  await s.audit({
    action: 'offers.cover.read',
    entityType: AUDIT.offer,
    entityId: offer.id,
    metadata: { versionNo: version.versionNo },
  });
  return { esi: stored.lines.some((line) => /^esi\./.test(line.code) && BigInt(line.amount) > 0n) };
}

/**
 * Whether the accepted offer's gross pay for a month is at or under a limit: for a joining form the
 * company gives only below that pay. Only yes or no leaves this module. Same permission, scope and
 * audit as `offerStatutoryCover`.
 */
export async function offeredGrossAtMost(
  s: ScopedSession,
  applicationId: string,
  limitPaise: bigint,
): Promise<boolean> {
  requirePermission(s, p['offers.terms.read']);
  const offer = await loadOfferByApplication(s, applicationId, p['offers.terms.read']);
  if (!offer) throw new NotFoundError();
  if (offer.state !== 'accepted' || !offer.acceptedVersionId)
    throw new ConflictError('errors.offers.notAccepted');
  const [version] = await s.tx
    .select({ enc: offerVersions.breakdownEnc, versionNo: offerVersions.versionNo })
    .from(offerVersions)
    .where(and(eq(offerVersions.id, offer.acceptedVersionId)));
  if (!version) throw new NotFoundError();
  const stored = await openBreakdown(s.actor.orgId, version.enc);
  await s.audit({
    action: 'offers.cover.read',
    entityType: AUDIT.offer,
    entityId: offer.id,
    metadata: { versionNo: version.versionNo },
  });
  return BigInt(stored.totals.gross) <= limitPaise;
}
