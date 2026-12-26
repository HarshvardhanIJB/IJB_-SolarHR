import { and, eq, sql } from '@solarhr/db/orm';
import { applications, jobOpenings, offers, offerVersions } from '@solarhr/db';
import {
  ConflictError,
  defineApprovalEntity,
  submitForApproval,
  ValidationError,
  withdrawRequest,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { cancelSigning } from './signing';
import { closeExtensions } from './extensions';
import { requireFiguresRead } from './figure-reads';
import { cancelQueuedAppointments } from './outcome';
import {
  AUDIT,
  OFFER_APPROVAL,
  OFFER_WITHDRAWAL_APPROVAL,
  offersPermissions as p,
} from './permissions';
import { loadSeat, requireStaff, requirePermission, sessionToday } from './context';
import { offerEvents, notifyQuietly } from './notify';
import { nextState, type OfferAction, type OfferState } from './state';
import { addEvent, currentVersion, loadOfferRow, type OfferRow } from './views';

/*
 * The approval of an offer version and of the withdrawal of an accepted offer. Both are entities of
 * the approval engine; the workflows are data (seeded here, edited by people who manage workflows).
 * The handlers run in the decision's transaction: a throw rolls the decision back, so they do only
 * what is needed to move the record on. The person who proposed cannot approve (the engine refuses
 * the maker and the submitter at every step).
 */

const link = (offer: Pick<OfferRow, 'applicationId'>) =>
  `/staff/hiring/offers/${offer.applicationId}`;

async function context(c: ApprovalOutcomeContext) {
  const tx = c.trusted.tx;
  const [version] = await tx
    .select()
    .from(offerVersions)
    .where(and(eq(offerVersions.id, c.request.entityId)));
  if (!version) throw new ConflictError('errors.offers.notFound');
  const [offer] = await tx.select().from(offers).where(eq(offers.id, version.offerId));
  if (!offer) throw new ConflictError('errors.offers.notFound');
  const [app] = await tx
    .select({ name: applications.fullName, title: jobOpenings.publicTitle })
    .from(applications)
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .where(eq(applications.id, offer.applicationId));
  return { version, offer, candidateName: app?.name ?? '', openingTitle: app?.title ?? '' };
}

async function moveOffer(
  c: ApprovalOutcomeContext,
  offer: OfferRow,
  action: OfferAction,
  extra: Partial<typeof offers.$inferInsert> = {},
): Promise<OfferState> {
  const to = nextState(offer.state as OfferState, action);
  if (!to) throw new ConflictError('errors.offers.badTransition');
  await c.trusted.tx
    .update(offers)
    .set({ state: to, ...extra })
    .where(eq(offers.id, offer.id));
  return to;
}

async function closeVersion(
  c: ApprovalOutcomeContext,
  versionId: string,
  status: 'returned' | 'rejected',
  comment: string | null,
): Promise<void> {
  const [row] = await c.trusted.tx
    .select()
    .from(offerVersions)
    .where(eq(offerVersions.id, versionId));
  // Already closed (the maker took it back before a later decision): nothing to do.
  if (!row || row.status !== 'pending') return;
  await c.trusted.tx
    .update(offerVersions)
    .set({ status, returnedComment: comment })
    .where(eq(offerVersions.id, versionId));
}

defineApprovalEntity({
  entityType: OFFER_APPROVAL,
  subject: 'none',
  noSubjectReason:
    'candidates are not people records until conversion; internal applicants are an open item',
  // Every approver of a letter with typed figures has ticked that they read them.
  beforeApprove: async (c) => {
    const { version } = await context(c);
    await requireFiguresRead(c.trusted, version, c.session.actor.userId);
  },
  onApproved: async (c) => {
    const { version, offer, candidateName, openingTitle } = await context(c);
    if (version.status !== 'pending') throw new ConflictError('errors.offers.notPending');
    await c.trusted.tx
      .update(offerVersions)
      .set({ status: 'approved', approvedAt: new Date(), letterState: 'queued' })
      .where(eq(offerVersions.id, version.id));
    await moveOffer(c, offer, 'approve');
    await c.session.audit({
      action: 'offers.version.approve',
      entityType: AUDIT.version,
      entityId: version.id,
      before: { state: offer.state },
      after: { state: 'approved' },
      metadata: { offerId: offer.id, versionNo: version.versionNo, requestId: c.request.id },
    });
    await addEvent(c.session, {
      offerId: offer.id,
      versionId: version.id,
      kind: 'approved',
      detail: { versionNo: version.versionNo },
    });
    await notifyQuietly(
      c.session,
      offerEvents.approved,
      [offer.createdBy, version.createdBy],
      { candidateName, openingTitle },
      link(offer),
    );
  },
  onRejected: async (c) => {
    const { version, offer, candidateName, openingTitle } = await context(c);
    await closeVersion(c, version.id, 'rejected', c.comment);
    await moveOffer(c, offer, 'reject');
    await c.session.audit({
      action: 'offers.version.reject',
      entityType: AUDIT.version,
      entityId: version.id,
      before: { state: offer.state },
      after: { state: 'rejected' },
      metadata: { offerId: offer.id, versionNo: version.versionNo, requestId: c.request.id },
    });
    await addEvent(c.session, {
      offerId: offer.id,
      versionId: version.id,
      kind: 'rejected',
      note: c.comment,
    });
    await notifyQuietly(
      c.session,
      offerEvents.returned,
      [offer.createdBy, version.createdBy],
      { candidateName, openingTitle, outcome: 'rejected' },
      link(offer),
    );
  },
  onSentBack: async (c) => {
    const { version, offer, candidateName, openingTitle } = await context(c);
    await closeVersion(c, version.id, 'returned', c.comment);
    await moveOffer(c, offer, 'send_back');
    await c.session.audit({
      action: 'offers.version.send_back',
      entityType: AUDIT.version,
      entityId: version.id,
      before: { state: offer.state },
      after: { state: 'draft' },
      metadata: { offerId: offer.id, versionNo: version.versionNo, requestId: c.request.id },
    });
    await addEvent(c.session, {
      offerId: offer.id,
      versionId: version.id,
      kind: 'sent_back',
      note: c.comment,
    });
    await notifyQuietly(
      c.session,
      offerEvents.returned,
      [offer.createdBy, version.createdBy],
      { candidateName, openingTitle, outcome: 'sent back for changes' },
      link(offer),
    );
  },
  onWithdrawn: async (c) => {
    const { version, offer } = await context(c);
    // Closing an old request after a new version was made leaves the offer where it is.
    if (offer.state !== 'pending_approval' || version.status !== 'pending') return;
    await closeVersion(c, version.id, 'returned', 'Taken back by the person who proposed it.');
    await moveOffer(c, offer, 'withdraw_request');
    await c.session.audit({
      action: 'offers.version.take_back',
      entityType: AUDIT.version,
      entityId: version.id,
      before: { state: offer.state },
      after: { state: 'draft' },
      metadata: { offerId: offer.id, versionNo: version.versionNo, requestId: c.request.id },
    });
    await addEvent(c.session, { offerId: offer.id, versionId: version.id, kind: 'taken_back' });
  },
});

// -------------------------------------------------------------------------- withdrawal approval

async function withdrawalContext(c: ApprovalOutcomeContext) {
  const [offer] = await c.trusted.tx.select().from(offers).where(eq(offers.id, c.request.entityId));
  if (!offer) throw new ConflictError('errors.offers.notFound');
  const [app] = await c.trusted.tx
    .select({ name: applications.fullName, title: jobOpenings.publicTitle })
    .from(applications)
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .where(eq(applications.id, offer.applicationId));
  return { offer, candidateName: app?.name ?? '', openingTitle: app?.title ?? '' };
}

async function backToAccepted(c: ApprovalOutcomeContext, outcome: string) {
  const { offer, candidateName, openingTitle } = await withdrawalContext(c);
  if (offer.state !== 'withdrawal_pending') return;
  await moveOffer(c, offer, 'reject_withdrawal', {
    stateBeforeWithdrawal: null,
    withdrawReason: null,
  });
  await c.session.audit({
    action: 'offers.offer.withdrawal_declined',
    entityType: AUDIT.offer,
    entityId: offer.id,
    before: { state: 'withdrawal_pending' },
    after: { state: 'accepted' },
    metadata: { requestId: c.request.id, outcome },
  });
  await addEvent(c.session, {
    offerId: offer.id,
    kind: 'withdrawal_declined',
    note: c.comment,
    detail: { outcome },
  });
  await notifyQuietly(
    c.session,
    offerEvents.withdrawalDecided,
    [offer.updatedBy, offer.createdBy],
    { candidateName, openingTitle, outcome },
    link(offer),
  );
}

defineApprovalEntity({
  entityType: OFFER_WITHDRAWAL_APPROVAL,
  subject: 'none',
  noSubjectReason:
    'candidates are not people records until conversion; internal applicants are an open item',
  onApproved: async (c) => {
    const { offer, candidateName, openingTitle } = await withdrawalContext(c);
    if (offer.state !== 'withdrawal_pending') throw new ConflictError('errors.offers.notPending');
    await moveOffer(c, offer, 'approve_withdrawal');
    await c.session.audit({
      action: 'offers.offer.withdraw',
      entityType: AUDIT.offer,
      entityId: offer.id,
      before: { state: 'withdrawal_pending' },
      after: { state: 'withdrawn' },
      metadata: { requestId: c.request.id, approved: true },
    });
    await addEvent(c.session, {
      offerId: offer.id,
      kind: 'withdrawn',
      note: offer.withdrawReason,
      detail: { approved: true },
    });
    await cancelSigning(c.trusted, offer.id);
    await cancelQueuedAppointments(c.trusted, offer.id);
    await notifyQuietly(
      c.session,
      offerEvents.withdrawalDecided,
      [offer.updatedBy, offer.createdBy],
      { candidateName, openingTitle, outcome: 'approved' },
      link(offer),
    );
    if (offer.candidateUserId) {
      await notifyQuietly(
        c.session,
        offerEvents.withdrawn,
        [offer.candidateUserId],
        { companyName: 'The company', openingTitle },
        '/candidate/applications',
      );
    }
  },
  onRejected: (c) => backToAccepted(c, 'declined'),
  onSentBack: (c) => backToAccepted(c, 'sent back'),
  onWithdrawn: (c) => backToAccepted(c, 'taken back'),
});

// ------------------------------------------------------------------------------- staff actions

/** The maker takes the proposal back out of approval; the version is closed and a new one is next. */
export async function takeBackProposal(s: ScopedSession, offerId: string): Promise<void> {
  requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const offer = await loadOfferRow(s, offerId, p['offers.offer.manage'], { lock: true });
  if (offer.state !== 'pending_approval') throw new ConflictError('errors.offers.notPending');
  const version = await currentVersion(s, offer, { lock: true });
  // The open request of this version.
  const [request] = (
    await s.tx.execute<{ id: string }>(
      sql`select id from approval_requests
           where org_id = ${s.actor.orgId}::uuid and entity_type = ${OFFER_APPROVAL}
             and entity_id = ${version.id}::uuid and status in ('pending', 'sent_back')
           order by created_at desc limit 1`,
    )
  ).rows;
  if (!request) throw new ConflictError('errors.offers.notPending');
  // Only the person who submitted may withdraw the request (the engine checks).
  await withdrawRequest(s, request.id, { comment: null });
}

export const WITHDRAWAL_REASON = { min: 10, max: 300 } as const;

/**
 * Withdraws an offer with a reason. An accepted offer cannot be withdrawn on one person's word:
 * the offer waits (`withdrawal_pending`) for the approval workflow of withdrawals. Anything before
 * acceptance is withdrawn at once; a signing request still open is cancelled and a candidate who has
 * seen the offer is told in the app.
 */
export async function withdrawOffer(
  s: ScopedSession,
  offerId: string,
  input: { reason: string },
): Promise<{ state: OfferState; approvalRequestId: string | null }> {
  const userId = requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const reason = (input.reason ?? '').trim();
  if (reason.length < WITHDRAWAL_REASON.min || reason.length > WITHDRAWAL_REASON.max)
    throw new ValidationError('errors.offers.reasonRequired');
  const offer = await loadOfferRow(s, offerId, p['offers.offer.manage'], { lock: true });
  const [app] = await s.tx
    .select({ name: applications.fullName, title: jobOpenings.publicTitle })
    .from(applications)
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .where(eq(applications.id, offer.applicationId));
  const state = offer.state as OfferState;

  if (state === 'accepted') {
    const seat = await loadSeat(s.tx, s.actor.orgId, offer.positionId, await sessionToday(s));
    await s.tx
      .update(offers)
      .set({
        state: 'withdrawal_pending',
        stateBeforeWithdrawal: state,
        withdrawReason: reason,
        updatedBy: userId,
      })
      .where(eq(offers.id, offer.id));
    await addEvent(s, { offerId: offer.id, kind: 'withdrawal_requested', note: reason });
    await s.audit({
      action: 'offers.offer.request_withdrawal',
      entityType: AUDIT.offer,
      entityId: offer.id,
      before: { state },
      after: { state: 'withdrawal_pending' },
      metadata: { reason },
    });
    const facts = {
      departmentId: offer.departmentId,
      ...(offer.legalEntityId ? { legalEntityId: offer.legalEntityId } : {}),
      grade: seat.gradeCode,
      gradeRank: seat.gradeRank,
    };
    const request = await submitForApproval(s, {
      entityType: OFFER_WITHDRAWAL_APPROVAL,
      entityId: offer.id,
      makerId: userId,
      title: `Withdraw accepted offer for ${app?.title ?? 'the opening'}`.slice(0, 200),
      facts,
    });
    return { state: 'withdrawal_pending', approvalRequestId: request.id };
  }

  const to = nextState(state, 'withdraw');
  if (!to) throw new ConflictError('errors.offers.badTransition');
  await s.tx
    .update(offers)
    .set({ state: to, withdrawReason: reason, updatedBy: userId })
    .where(eq(offers.id, offer.id));
  await addEvent(s, { offerId: offer.id, kind: 'withdrawn', note: reason });
  await s.audit({
    action: 'offers.offer.withdraw',
    entityType: AUDIT.offer,
    entityId: offer.id,
    before: { state },
    after: { state: to },
    metadata: { reason },
  });
  await cancelSigning(s, offer.id);
  await closeExtensions(s, offer.id);
  if (offer.candidateUserId && ['sent', 'revision_requested', 'expired'].includes(state)) {
    await notifyQuietly(
      s,
      offerEvents.withdrawn,
      [offer.candidateUserId],
      { companyName: 'The company', openingTitle: app?.title ?? '' },
      '/candidate/applications',
    );
  }
  return { state: to, approvalRequestId: null };
}
