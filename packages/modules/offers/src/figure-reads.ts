import { and, eq, inArray } from '@solarhr/db/orm';
import {
  approvalRequests,
  approvalRequestSteps,
  offerEvents,
  offerExtensions,
  offers,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  getFieldCipher,
  revealPermission,
  type ScopedSession,
} from '@solarhr/core';
import { openBreakdown } from './compute';
import type { Figure, FigureFacts } from './figures';
import {
  AUDIT,
  OFFER_APPROVAL,
  OFFER_EXTENSION_APPROVAL,
  offersPermissions as p,
  WORDING_PURPOSE,
} from './permissions';
import { figureFacts, versionFigures } from './source';
import { addEvent, canActOn, openPay, type OfferRow, type VersionRow } from './views';

/*
 * The record that an approver read the figures typed into a letter, and the check their approval
 * makes of it. The scan refuses nothing; this is what stands between a typed figure and the
 * candidate: a person with authority has seen it beside the proposal and said so.
 */

const READ = 'figures_read';

/** The version's figure facts, with another validity date than its own (an extension's). */
export async function factsFor(
  s: ScopedSession,
  version: VersionRow,
  validUntil: string,
): Promise<FigureFacts> {
  const orgId = s.actor.orgId;
  return figureFacts({
    annualPayPaise: await openPay(orgId, version.annualPayEnc),
    breakdown: await openBreakdown(orgId, version.breakdownEnc),
    joiningDate: version.joiningDate,
    validUntil,
    probationMonths: version.probationMonths,
    noticeDays: version.noticeDays,
  });
}

/** The longer validity of this version that is waiting for its decision, if any. */
export async function waitingExtension(s: ScopedSession, offerId: string, versionId: string) {
  const [row] = await s.tx
    .select({ id: offerExtensions.id, toDate: offerExtensions.toDate })
    .from(offerExtensions)
    .where(
      and(
        eq(offerExtensions.offerId, offerId),
        eq(offerExtensions.versionId, versionId),
        inArray(offerExtensions.status, ['pending']),
      ),
    );
  return row ?? null;
}

/** The step now waiting for a decision on a version, or on its extension; null when none is. */
export async function waitingStep(
  s: ScopedSession,
  versionId: string,
  extensionId: string | null,
): Promise<string | null> {
  const [row] = await s.tx
    .select({ id: approvalRequestSteps.id })
    .from(approvalRequestSteps)
    .innerJoin(approvalRequests, eq(approvalRequests.id, approvalRequestSteps.requestId))
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, extensionId ? OFFER_EXTENSION_APPROVAL : OFFER_APPROVAL),
        eq(approvalRequests.entityId, extensionId ?? versionId),
        eq(approvalRequests.status, 'pending'),
        eq(approvalRequestSteps.status, 'active'),
      ),
    );
  return row?.id ?? null;
}

/** Who has ticked for a version: at which step, and for which extension (null: the version). */
export async function figureReads(s: ScopedSession, versionId: string) {
  const rows = await s.tx
    .select({ by: offerEvents.actorId, detail: offerEvents.detail })
    .from(offerEvents)
    .where(and(eq(offerEvents.versionId, versionId), eq(offerEvents.kind, READ)));
  return rows.map((r) => {
    const detail = r.detail as { extensionId?: string | null; stepId?: string };
    return { by: r.by, extensionId: detail.extensionId ?? null, stepId: detail.stepId ?? null };
  });
}

export async function recordFiguresRead(
  s: ScopedSession,
  input: {
    offerId: string;
    versionId: string;
    extensionId: string | null;
    /** The approval step this tick is for: the next step asks again. */
    stepId: string;
    userId: string;
    figures: readonly Figure[];
  },
): Promise<void> {
  // The list holds amounts, so it is sealed like the wording it was read from.
  const list = await getFieldCipher().encrypt(
    JSON.stringify(
      input.figures.map((f) => ({ text: f.text, proposal: f.proposal, differs: f.differs })),
    ),
    { orgId: s.actor.orgId, purpose: WORDING_PURPOSE },
  );
  const detail = {
    extensionId: input.extensionId,
    stepId: input.stepId,
    count: input.figures.length,
    differing: input.figures.filter((f) => f.differs).length,
  };
  await addEvent(s, {
    offerId: input.offerId,
    versionId: input.versionId,
    kind: READ,
    detail: { ...detail, list },
  });
  await s.audit({
    action: 'offers.version.figures_read',
    entityType: AUDIT.version,
    entityId: input.versionId,
    metadata: { offerId: input.offerId, readBy: input.userId, ...detail },
  });
}

/**
 * Who may read an offer's letter, its wording and the figures in it: someone who may see the offer
 * and either builds offers or may reveal pay, for this offer's place. Standing in for an approver
 * does not give it.
 */
export async function mayReadFigures(who: ScopedSession, offer: OfferRow): Promise<boolean> {
  if (!(await canActOn(who, p['offers.offer.read'], offer))) return false;
  return (
    (await canActOn(who, p['offers.offer.manage'], offer)) ||
    (await canActOn(who, revealPermission('salary'), offer))
  );
}

/**
 * Refuses an approval by someone who has not ticked that they read the typed figures. `validUntil`
 * and `extensionId` are an extension's: the figures are then read against the new date.
 */
export async function requireFiguresRead(
  s: ScopedSession,
  version: VersionRow,
  /** The person deciding, with their own permissions. */
  decider: ScopedSession,
  extension: { id: string; toDate: string } | null = null,
): Promise<void> {
  const figures = await versionFigures(
    s,
    version,
    extension ? await factsFor(s, version, extension.toDate) : undefined,
  );
  if (figures.length === 0) return;
  // Someone who may not read them is never asked to tick: the request waits for one who may.
  const [offer] = await s.tx.select().from(offers).where(eq(offers.id, version.offerId));
  if (!offer || !(await mayReadFigures(decider, offer)))
    throw new AccessDeniedError('errors.offers.figuresNoAccess');
  const step = await waitingStep(s, version.id, extension?.id ?? null);
  const reads = await figureReads(s, version.id);
  if (!reads.some((r) => r.by === decider.actor.userId && r.stepId === step))
    throw new ConflictError('errors.offers.figuresUnread');
}
