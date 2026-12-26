import { z } from 'zod';
import { and, desc, eq, gt, inArray, ne } from '@solarhr/db/orm';
import {
  applications,
  approvalRequests,
  approvalRequestSteps,
  jobOpenings,
  offerExtensions,
  offers,
  offerVersions,
} from '@solarhr/db';
import {
  ConflictError,
  defineApprovalEntity,
  submitForApproval,
  ValidationError,
  withdrawRequestAsSystem,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { orgToday, requirePermission, requireStaff, sessionToday, trustedSession } from './context';
import { requireFiguresRead } from './figure-reads';
import { notifyQuietly, offerEvents } from './notify';
import {
  AUDIT,
  OFFER_APPROVAL,
  OFFER_EXTENSION_APPROVAL,
  offersPermissions as p,
} from './permissions';
import { getSettings } from './proposals';
import { addDays, isIsoDate, validUntilOf } from './state';
import { addEvent, currentVersion, loadOfferRow } from './views';

/*
 * A longer validity for an offer that has been sent: asked with a reason, decided by the offer's
 * own approvers (never by the person asking), then printed by the worker (extension-worker.ts). The
 * offer stays sent throughout, so the candidate can still read and accept it.
 */

export const EXTENSION_REASON = { min: 10, max: 300 } as const;
/** With no company maximum set, the settings' own limit (a mechanic). */
export const EXTENSION_LIMIT_DAYS = 90;

/** Statuses in which an extension is still on its way. */
export const OPEN_EXTENSION = ['pending', 'approved', 'rendering', 'failed'] as const;

export const extensionInput = z.strictObject({
  validUntil: z.string(),
  reason: z.string().trim().min(EXTENSION_REASON.min).max(EXTENSION_REASON.max),
});
export type ExtensionInput = z.input<typeof extensionInput>;

/**
 * Ends whatever extension is waiting: the offer it would lengthen has moved on. A request still with
 * an approver is taken out of their inbox too.
 */
export async function closeExtensions(s: ScopedSession, offerId: string): Promise<void> {
  const closed = await s.tx
    .update(offerExtensions)
    .set({ status: 'cancelled' })
    .where(
      and(
        eq(offerExtensions.orgId, s.actor.orgId),
        eq(offerExtensions.offerId, offerId),
        // One that failed stays as it is: the offer's screen goes on saying so.
        inArray(offerExtensions.status, ['pending', 'approved']),
      ),
    )
    .returning({ id: offerExtensions.id });
  if (closed.length === 0) return;
  const waiting = await s.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, OFFER_EXTENSION_APPROVAL),
        inArray(
          approvalRequests.entityId,
          closed.map((e) => e.id),
        ),
        inArray(approvalRequests.status, ['pending', 'sent_back']),
      ),
    );
  for (const request of waiting) {
    await withdrawRequestAsSystem(trustedSession(s), request.id, {
      comment: 'The offer it would lengthen is no longer open for that.',
      causedBy: { entityType: AUDIT.extension, entityId: request.entityId },
    });
  }
}

export async function requestExtension(
  s: ScopedSession,
  offerId: string,
  raw: ExtensionInput,
): Promise<{ id: string; approvalRequestId: string }> {
  const userId = requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const parsed = extensionInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.offers.reasonRequired');
  const input = parsed.data;
  if (!isIsoDate(input.validUntil)) throw new ValidationError('errors.offers.badDate');
  const offer = await loadOfferRow(s, offerId, p['offers.offer.manage'], { lock: true });
  if (offer.state !== 'sent') throw new ConflictError('errors.offers.notSent');
  const version = await currentVersion(s, offer, { lock: true });
  // Approved before letters were frozen: there is no approved letter to print with a new date.
  if (!version.letterSourceEnc) throw new ConflictError('errors.offers.extension.notFrozen');
  const today = await sessionToday(s);
  const from = validUntilOf(version);
  if (from < today) throw new ConflictError('errors.offers.expired');
  const settings = await getSettings(s);
  // The maximum is for the whole time the offer is open, counted from the day it was sent.
  const sentOn = version.sentAt ? await orgToday(s.tx, s.actor.orgId, version.sentAt) : today;
  const latest = addDays(sentOn, settings?.maxValidityDays ?? EXTENSION_LIMIT_DAYS);
  if (input.validUntil <= from) throw new ValidationError('errors.offers.extension.notLater');
  if (input.validUntil > latest) throw new ValidationError('errors.offers.extension.tooLong');
  if (input.validUntil > version.joiningDate)
    throw new ValidationError('errors.offers.extension.afterJoining');

  const open = await s.tx
    .select({ id: offerExtensions.id, status: offerExtensions.status })
    .from(offerExtensions)
    .where(
      and(
        eq(offerExtensions.offerId, offer.id),
        inArray(offerExtensions.status, [...OPEN_EXTENSION]),
      ),
    );
  if (open.some((e) => e.status !== 'failed'))
    throw new ConflictError('errors.offers.extension.alreadyAsked');
  // One whose letter could not be printed is given up for the new request.
  await s.tx
    .update(offerExtensions)
    .set({ status: 'cancelled' })
    .where(and(eq(offerExtensions.offerId, offer.id), eq(offerExtensions.status, 'failed')));

  const [row] = await s.tx
    .insert(offerExtensions)
    .values({
      orgId: s.actor.orgId,
      offerId: offer.id,
      versionId: version.id,
      fromDate: from,
      toDate: input.validUntil,
      reason: input.reason,
      createdBy: userId,
      updatedBy: userId,
    })
    .returning();
  await addEvent(s, {
    offerId: offer.id,
    versionId: version.id,
    kind: 'extension_requested',
    note: input.reason,
    detail: { from, to: input.validUntil },
  });
  await s.audit({
    action: 'offers.extension.request',
    entityType: AUDIT.extension,
    entityId: row!.id,
    metadata: { offerId: offer.id, from, to: input.validUntil },
  });
  const [app] = await s.tx
    .select({ title: jobOpenings.publicTitle })
    .from(applications)
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .where(eq(applications.id, offer.applicationId));
  // Whether the offer itself went beyond HR to a director.
  const [directed] = await s.tx
    .select({ id: approvalRequestSteps.id })
    .from(approvalRequestSteps)
    .innerJoin(approvalRequests, eq(approvalRequests.id, approvalRequestSteps.requestId))
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, OFFER_APPROVAL),
        eq(approvalRequests.entityId, version.id),
        eq(approvalRequests.status, 'approved'),
        ne(approvalRequestSteps.status, 'skipped'),
        gt(approvalRequestSteps.stepOrder, 1),
      ),
    )
    .limit(1);
  const request = await submitForApproval(s, {
    entityType: OFFER_EXTENSION_APPROVAL,
    entityId: row!.id,
    makerId: userId,
    title: `Longer validity for an offer: ${app?.title ?? 'an opening'}`.slice(0, 200),
    facts: {
      departmentId: offer.departmentId,
      ...(offer.legalEntityId ? { legalEntityId: offer.legalEntityId } : {}),
      directorApprovedOffer: Boolean(directed),
    },
  });
  return { id: row!.id, approvalRequestId: request.id };
}

async function context(c: ApprovalOutcomeContext) {
  const [row] = await c.trusted.tx
    .select({ extension: offerExtensions, offer: offers, version: offerVersions })
    .from(offerExtensions)
    .innerJoin(offers, eq(offers.id, offerExtensions.offerId))
    .innerJoin(offerVersions, eq(offerVersions.id, offerExtensions.versionId))
    .where(eq(offerExtensions.id, c.request.entityId));
  if (!row) throw new ConflictError('errors.offers.notFound');
  return row;
}

async function decided(c: ApprovalOutcomeContext, status: 'rejected' | 'cancelled') {
  const { extension, offer, version } = await context(c);
  // Already closed with the offer: nothing to do.
  if (extension.status !== 'pending') return;
  await c.trusted.tx
    .update(offerExtensions)
    .set({ status })
    .where(eq(offerExtensions.id, extension.id));
  await addEvent(c.session, {
    offerId: offer.id,
    versionId: version.id,
    kind: 'extension_declined',
    note: c.comment,
  });
  await c.session.audit({
    action: 'offers.extension.decline',
    entityType: AUDIT.extension,
    entityId: extension.id,
    metadata: { offerId: offer.id, requestId: c.request.id, outcome: status },
  });
  await tell(c, offer, extension.createdBy, status === 'rejected' ? 'declined' : 'taken back');
}

async function tell(
  c: ApprovalOutcomeContext,
  offer: typeof offers.$inferSelect,
  requester: string | null,
  outcome: string,
) {
  const [app] = await c.trusted.tx
    .select({ name: applications.fullName, title: jobOpenings.publicTitle })
    .from(applications)
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .where(eq(applications.id, offer.applicationId));
  await notifyQuietly(
    c.session,
    offerEvents.extensionDecided,
    [requester, offer.createdBy],
    { candidateName: app?.name ?? '', openingTitle: app?.title ?? '', outcome },
    `/staff/hiring/offers/${offer.applicationId}`,
  );
}

defineApprovalEntity({
  entityType: OFFER_EXTENSION_APPROVAL,
  subject: 'none',
  noSubjectReason:
    'candidates are not people records until conversion; internal applicants are an open item',
  // Closed by the system when the offer is answered, withdrawn or runs out.
  systemWithdrawable: true,
  // The approved words print again with the new date: typed figures are read against it.
  beforeApprove: async (c) => {
    const { extension, version } = await context(c);
    await requireFiguresRead(c.trusted, version, c.session.actor.userId, {
      id: extension.id,
      toDate: extension.toDate,
    });
  },
  onApproved: async (c) => {
    const { extension, offer, version } = await context(c);
    if (extension.status !== 'pending') throw new ConflictError('errors.offers.notPending');
    if (offer.state !== 'sent') throw new ConflictError('errors.offers.notOpen');
    // One that ran out while it waited is not brought back to life.
    if (validUntilOf(version) < (await sessionToday(c.trusted)))
      throw new ConflictError('errors.offers.expired');
    await c.trusted.tx
      .update(offerExtensions)
      .set({ status: 'approved' })
      .where(eq(offerExtensions.id, extension.id));
    await addEvent(c.session, {
      offerId: offer.id,
      versionId: version.id,
      kind: 'extension_approved',
      detail: { from: extension.fromDate, to: extension.toDate },
    });
    await c.session.audit({
      action: 'offers.extension.approve',
      entityType: AUDIT.extension,
      entityId: extension.id,
      metadata: { offerId: offer.id, requestId: c.request.id, to: extension.toDate },
    });
    await tell(c, offer, extension.createdBy, 'approved');
  },
  onRejected: (c) => decided(c, 'rejected'),
  onSentBack: (c) => decided(c, 'rejected'),
  onWithdrawn: (c) => decided(c, 'cancelled'),
});

/** The latest extension of an offer, for its screen. */
export async function latestExtension(s: ScopedSession, offerId: string) {
  const [row] = await s.tx
    .select()
    .from(offerExtensions)
    .where(and(eq(offerExtensions.orgId, s.actor.orgId), eq(offerExtensions.offerId, offerId)))
    .orderBy(desc(offerExtensions.createdAt))
    .limit(1);
  return row ?? null;
}
