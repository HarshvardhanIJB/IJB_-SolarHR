import { z } from 'zod';
import { and, desc, eq, inArray, or } from '@solarhr/db/orm';
import {
  applications,
  documentVersions,
  jobOpenings,
  locations,
  offerEvents,
  offerExtensions,
  offers,
  offerVersions,
  orgs,
  signatures,
  signingRequests,
  type Database,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { requestSigningDownload, signDocument } from '@solarhr/core/esign';
import type { DocumentDeps } from '@solarhr/core/documents';
import { AUDIT } from './permissions';
import { orgToday, trustedSession, loadSeat } from './context';
import { notifyQuietly, offerEvents as events } from './notify';
import { cancelSigning } from './signing';
import { runOfferAcceptedHooks } from './terms';
import { addEvent, currentVersion, openPay, type OfferRow, type VersionRow } from './views';
import { openBreakdown, type StoredBreakdown } from './compute';
import { lockSeat, otherOfferOnSeat, seatFilled } from './seat';
import { CANDIDATE_VISIBLE_STATES, nextState, validUntilOf, type OfferState } from './state';
import { closeExtensions } from './extensions';
import { usersWithPermissionIn } from './recipients';

/*
 * What the candidate sees and does (OFR-05). Only the candidate the offer belongs to can open it:
 * every read and write below filters on the signed-in candidate's own account, and an offer that is
 * not theirs, or that has not been sent, is "not found". The candidate reads the letter and the
 * breakdown, then accepts with the platform's e-signature (they are the signer), declines with a
 * reason, or asks for a revision with a note. They see their own offer in full, so nothing here is masked.
 */

export function requireCandidate(actor: Actor): string {
  if (actor.userType !== 'candidate' || !actor.userId || !actor.active)
    throw new AccessDeniedError();
  return actor.userId;
}

export interface CandidateOfferSummary {
  id: string;
  state: OfferState;
  openingTitle: string;
  validUntil: string;
  sentAt: string | null;
}

export interface CandidateOfferView {
  id: string;
  state: OfferState;
  companyName: string;
  openingTitle: string;
  positionTitle: string;
  department: string;
  location: string | null;
  joiningDate: string;
  validUntil: string;
  probationMonths: number | null;
  noticeDays: number | null;
  annualPayPaise: string;
  monthlyPaise: string;
  breakdown: StoredBreakdown;
  sentAt: string | null;
  respondedAt: string | null;
  /** The candidate may reply now. */
  canRespond: boolean;
  /** The letter is there to open (a PDF link comes from `getMyOfferLetter`). */
  hasLetter: boolean;
  signedAt: string | null;
  /** The candidate's own replies, newest first. */
  replies: { kind: string; at: string }[];
  /** The date was moved after the offer was sent: the date it first had. */
  extendedFrom: string | null;
}

async function myOfferRow(s: ScopedSession, userId: string, offerId: string, lock = false) {
  const query = s.tx
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.orgId, s.actor.orgId),
        eq(offers.id, offerId),
        eq(offers.candidateUserId, userId),
        inArray(offers.state, [...CANDIDATE_VISIBLE_STATES]),
      ),
    );
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw new NotFoundError();
  return row;
}

/** The offers sent to this candidate, newest first. */
export async function listMyOffers(db: Database, actor: Actor): Promise<CandidateOfferSummary[]> {
  const userId = requireCandidate(actor);
  return withScope(db, actor, async (s) => {
    const rows = await s.tx
      .select({ offer: offers, version: offerVersions, title: jobOpenings.publicTitle })
      .from(offers)
      .innerJoin(
        offerVersions,
        and(
          eq(offerVersions.offerId, offers.id),
          eq(offerVersions.versionNo, offers.currentVersionNo),
        ),
      )
      .innerJoin(jobOpenings, eq(jobOpenings.id, offers.openingId))
      .where(
        and(
          eq(offers.orgId, actor.orgId),
          eq(offers.candidateUserId, userId),
          inArray(offers.state, [...CANDIDATE_VISIBLE_STATES]),
        ),
      )
      .orderBy(desc(offers.sentAt));
    return rows.map((r) => ({
      id: r.offer.id,
      state: r.offer.state as OfferState,
      openingTitle: r.title,
      validUntil: validUntilOf(r.version),
      sentAt: r.offer.sentAt?.toISOString() ?? null,
    }));
  });
}

/** The offer in full, as the candidate reads it. The first time they open it is recorded. */
export async function getMyOffer(
  db: Database,
  actor: Actor,
  offerId: string,
): Promise<CandidateOfferView> {
  const userId = requireCandidate(actor);
  return withScope(db, actor, async (s) => {
    const offer = await myOfferRow(s, userId, offerId, true);
    // The version the candidate has been shown: the one sent (the current one, or the one accepted).
    const version = offer.acceptedVersionId
      ? await versionById(s, offer.acceptedVersionId)
      : await currentVersion(s, offer);
    if (!offer.firstViewedAt && offer.state === 'sent') {
      await s.tx.update(offers).set({ firstViewedAt: new Date() }).where(eq(offers.id, offer.id));
      await addEvent(s, { offerId: offer.id, versionId: version.id, kind: 'viewed' });
    }
    const orgId = actor.orgId;
    const [org] = await s.tx
      .select({ name: orgs.name, tz: orgs.timezone })
      .from(orgs)
      .where(eq(orgs.id, orgId));
    const [opening] = await s.tx
      .select({ title: jobOpenings.publicTitle })
      .from(jobOpenings)
      .where(eq(jobOpenings.id, offer.openingId));
    const seat = await loadSeat(s.tx, orgId, offer.positionId, version.joiningDate);
    const [place] = version.locationId
      ? await s.tx
          .select({ name: locations.name, city: locations.city })
          .from(locations)
          .where(eq(locations.id, version.locationId))
      : [];
    const annual = await openPay(orgId, version.annualPayEnc);
    const today = await orgToday(s.tx, orgId);
    const replies = await s.tx
      .select({ kind: offerEvents.kind, at: offerEvents.createdAt })
      .from(offerEvents)
      .where(
        and(
          eq(offerEvents.offerId, offer.id),
          eq(offerEvents.actorKind, 'candidate'),
          inArray(offerEvents.kind, ['accepted', 'declined', 'revision_requested']),
        ),
      )
      .orderBy(desc(offerEvents.createdAt));
    let signedAt: string | null = null;
    if (version.signingRequestId) {
      const [sig] = await s.tx
        .select({ at: signatures.signedAt })
        .from(signatures)
        .where(eq(signatures.requestId, version.signingRequestId));
      signedAt = sig?.at.toISOString() ?? null;
    }
    return {
      id: offer.id,
      state: offer.state as OfferState,
      companyName: org?.name ?? '',
      openingTitle: opening?.title ?? '',
      positionTitle: seat.title,
      department: seat.departmentName,
      location: place ? `${place.name}, ${place.city}` : null,
      joiningDate: version.joiningDate,
      validUntil: validUntilOf(version),
      extendedFrom: version.extendedUntil ? version.validUntil : null,
      probationMonths: version.probationMonths,
      noticeDays: version.noticeDays,
      annualPayPaise: annual.toString(),
      monthlyPaise: (annual / 12n).toString(),
      breakdown: await openBreakdown(orgId, version.breakdownEnc),
      sentAt: offer.sentAt?.toISOString() ?? null,
      respondedAt: offer.respondedAt?.toISOString() ?? null,
      canRespond: offer.state === 'sent' && validUntilOf(version) >= today,
      hasLetter: version.signingRequestId !== null,
      signedAt,
      replies: replies.map((r) => ({ kind: r.kind, at: r.at.toISOString() })),
    };
  });
}

async function versionById(s: ScopedSession, id: string): Promise<VersionRow> {
  const [row] = await s.tx.select().from(offerVersions).where(eq(offerVersions.id, id));
  if (!row) throw new NotFoundError();
  return row;
}

/** A short-lived link to the letter (signed once accepted). Only the candidate it belongs to gets one. */
export async function getMyOfferLetter(
  db: Database,
  actor: Actor,
  offerId: string,
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string; letterRef: string }> {
  const userId = requireCandidate(actor);
  return withScope(db, actor, async (s) => {
    const offer = await myOfferRow(s, userId, offerId);
    const version = offer.acceptedVersionId
      ? await versionById(s, offer.acceptedVersionId)
      : await currentVersion(s, offer);
    if (!version.signingRequestId) throw new NotFoundError();
    const download = await requestSigningDownload(s, version.signingRequestId, deps);
    // Sent back on accepting, so a letter issued again since it was opened is not signed unread.
    return { ...download, letterRef: version.signingRequestId };
  });
}

/**
 * The candidate's own offer that a signing request belongs to, the current one or one an extension
 * replaced, so the link in an old notice still leads somewhere. Null for anything else.
 */
export async function offerForSigningRequest(
  db: Database,
  actor: Actor,
  requestId: string,
): Promise<{ offerId: string } | null> {
  const userId = requireCandidate(actor);
  return withScope(db, actor, async (s) => {
    const [row] = await s.tx
      .select({ offerId: offers.id })
      .from(offers)
      .innerJoin(offerVersions, eq(offerVersions.offerId, offers.id))
      .leftJoin(offerExtensions, eq(offerExtensions.versionId, offerVersions.id))
      .where(
        and(
          eq(offers.orgId, actor.orgId),
          eq(offers.candidateUserId, userId),
          or(
            eq(offerVersions.signingRequestId, requestId),
            eq(offerExtensions.previousSigningRequestId, requestId),
          ),
        ),
      )
      .limit(1);
    return row ?? null;
  });
}

// ------------------------------------------------------------------------------------- replies

export const acceptInput = z.strictObject({
  offerId: z.uuid(),
  method: z.enum(['typed', 'drawn']),
  typedName: z.string().trim().max(80).nullish(),
  /** A drawn signature, as the base64 of a PNG. */
  drawnPng: z.string().max(400_000).nullish(),
  consentAccepted: z.literal(true),
  /**
   * What opening the letter returned. Required once the offer has been extended: the letter was
   * issued again, and only the one that was opened is signed.
   */
  letterRef: z.uuid().nullish(),
});
export type AcceptInput = z.input<typeof acceptInput>;

const noteInput = z.string().trim().min(5).max(500);

export const declineInput = z.strictObject({ offerId: z.uuid(), reason: noteInput });
export const revisionInput = z.strictObject({ offerId: z.uuid(), note: noteInput });

async function hrRecipients(s: ScopedSession, offer: OfferRow, version: VersionRow) {
  const managers = await usersWithPermissionIn(s, 'offers.offer.manage');
  return [offer.createdBy, version.createdBy, offer.updatedBy, ...managers];
}

async function candidateInfo(s: ScopedSession, offer: OfferRow) {
  const [row] = await s.tx
    .select({ name: applications.fullName, title: jobOpenings.publicTitle })
    .from(applications)
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .where(eq(applications.id, offer.applicationId));
  return { candidateName: row?.name ?? '', openingTitle: row?.title ?? '' };
}

/** Why a candidate's yes could not be taken. */
export type RefusedYes = 'seat_filled' | 'seat_taken';

/**
 * The candidate said yes and was told to contact HR, so HR hears of it: on the offer's history, in
 * the audit trail and as a notice. Once for each sending, however often the button is pressed.
 */
async function recordRefusedYes(
  s: ScopedSession,
  offer: OfferRow,
  version: VersionRow,
  reason: RefusedYes,
): Promise<void> {
  const [last] = await s.tx
    .select({ kind: offerEvents.kind })
    .from(offerEvents)
    .where(
      and(eq(offerEvents.offerId, offer.id), inArray(offerEvents.kind, ['sent', 'accept_refused'])),
    )
    .orderBy(desc(offerEvents.createdAt))
    .limit(1);
  if (last?.kind === 'accept_refused') return;
  await addEvent(s, {
    offerId: offer.id,
    versionId: version.id,
    kind: 'accept_refused',
    actorKind: 'candidate',
    detail: { reason },
  });
  await s.audit({
    action: 'offers.offer.accept_refused',
    entityType: AUDIT.offer,
    entityId: offer.id,
    metadata: { versionNo: version.versionNo, reason },
  });
  const info = await candidateInfo(s, offer);
  await notifyQuietly(
    trustedSession(s),
    events.responded,
    await hrRecipients(s, offer, version),
    { ...info, answer: 'tried to accept, and the seat is not free. Open the offer' },
    `/staff/hiring/offers/${offer.applicationId}`,
  );
}

/**
 * Accepts the offer with a signature. The candidate is the signer (core's e-sign takes the signer
 * from the session, never from the request); on completion the offer becomes `accepted` and the
 * registered hooks run in the same transaction, so joining can take the agreed terms.
 */
export async function acceptOffer(
  db: Database,
  actor: Actor,
  raw: AcceptInput,
  deps: DocumentDeps = {},
): Promise<{ offerId: string; signedAt: string }> {
  const userId = requireCandidate(actor);
  const parsed = acceptInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.offers.invalidResponse');
  const input = parsed.data;
  const done = await withScope(db, actor, async (s) => {
    const offer = await myOfferRow(s, userId, input.offerId, true);
    if (offer.state !== 'sent') throw new ConflictError('errors.offers.notOpen');
    const version = await currentVersion(s, offer, { lock: true });
    const today = await orgToday(s.tx, actor.orgId);
    if (validUntilOf(version) < today) throw new ConflictError('errors.offers.expired');
    if (!version.signingRequestId) throw new ConflictError('errors.offers.notOpen');
    // A second yes for one seat (two offers out, from before sending refused it) and a yes for a seat
    // somebody will still be in are both refused. The candidate is not told why.
    await lockSeat(s, offer.positionId);
    const refused: RefusedYes | null = (await otherOfferOnSeat(s, offer, [
      'accepted',
      'withdrawal_pending',
    ]))
      ? 'seat_taken'
      : (await seatFilled(s, offer.positionId, version.joiningDate, today))
        ? 'seat_filled'
        : null;
    if (refused) {
      // Returned, not thrown: a throw here would take the record for HR back with it.
      await recordRefusedYes(s, offer, version, refused);
      return null;
    }
    if (version.extensionNo > 0 && !input.letterRef)
      throw new ConflictError('errors.offers.letterUnread');
    if (input.letterRef && input.letterRef !== version.signingRequestId)
      throw new ConflictError('errors.offers.letterReplaced');
    // What is about to be signed is what was printed from what was approved.
    if (version.letterSha256) {
      const [base] = await s.tx
        .select({ sha256: documentVersions.sha256 })
        .from(signingRequests)
        .innerJoin(documentVersions, eq(documentVersions.id, signingRequests.baseVersionId))
        .where(eq(signingRequests.id, version.signingRequestId));
      if (base?.sha256 !== version.letterSha256)
        throw new ConflictError('errors.offers.letterChanged');
    }
    const signed = await signDocument(
      s,
      {
        requestId: version.signingRequestId,
        method: input.method,
        ...(input.typedName ? { typedName: input.typedName } : {}),
        ...(input.drawnPng
          ? { drawnPng: Uint8Array.from(Buffer.from(input.drawnPng, 'base64')) }
          : {}),
        consentAccepted: true,
      },
      deps,
    );
    if (!signed.completed) throw new ConflictError('errors.offers.notOpen');
    const now = new Date();
    const to = nextState('sent', 'accept')!;
    await s.tx
      .update(offers)
      .set({ state: to, respondedAt: now, acceptedVersionId: version.id })
      .where(eq(offers.id, offer.id));
    await closeExtensions(s, offer.id);
    await addEvent(s, {
      offerId: offer.id,
      versionId: version.id,
      kind: 'accepted',
      detail: { method: input.method },
    });
    await s.audit({
      action: 'offers.offer.accept',
      entityType: AUDIT.offer,
      entityId: offer.id,
      before: { state: 'sent' },
      after: { state: to },
      metadata: { versionNo: version.versionNo, method: input.method },
    });
    const info = await candidateInfo(s, offer);
    await notifyQuietly(
      trustedSession(s),
      events.responded,
      await hrRecipients(s, offer, version),
      { ...info, answer: 'accepted the offer' },
      `/staff/hiring/offers/${offer.applicationId}`,
    );
    const accepted: OfferRow = {
      ...offer,
      state: to,
      respondedAt: now,
      acceptedVersionId: version.id,
    };
    await runOfferAcceptedHooks(trustedSession(s), accepted, version);
    return { offerId: offer.id, signedAt: now.toISOString() };
  });
  if (!done) throw new ConflictError('errors.offers.notAvailable');
  return done;
}

async function reply(
  db: Database,
  actor: Actor,
  offerId: string,
  action: 'decline' | 'request_revision',
  note: string,
) {
  const userId = requireCandidate(actor);
  return withScope(db, actor, async (s) => {
    const offer = await myOfferRow(s, userId, offerId, true);
    const to = nextState(offer.state as OfferState, action);
    if (!to) throw new ConflictError('errors.offers.notOpen');
    const version = await currentVersion(s, offer, { lock: true });
    await s.tx
      .update(offers)
      .set({ state: to, respondedAt: new Date() })
      .where(eq(offers.id, offer.id));
    const kind = action === 'decline' ? 'declined' : 'revision_requested';
    await addEvent(s, { offerId: offer.id, versionId: version.id, kind, note });
    await s.audit({
      action: `offers.offer.${action}`,
      entityType: AUDIT.offer,
      entityId: offer.id,
      before: { state: offer.state },
      after: { state: to },
      metadata: { versionNo: version.versionNo },
    });
    await cancelSigning(s, offer.id, `The candidate chose: ${kind.replace('_', ' ')}.`);
    await closeExtensions(s, offer.id);
    const info = await candidateInfo(s, offer);
    await notifyQuietly(
      trustedSession(s),
      events.responded,
      await hrRecipients(s, offer, version),
      { ...info, answer: action === 'decline' ? 'declined the offer' : 'asked for a revision' },
      `/staff/hiring/offers/${offer.applicationId}`,
    );
    return { offerId: offer.id, state: to };
  });
}

/** Declines the offer; the reason is kept on the offer for HR. */
export async function declineOffer(db: Database, actor: Actor, raw: z.input<typeof declineInput>) {
  const parsed = declineInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.offers.invalidResponse');
  return reply(db, actor, parsed.data.offerId, 'decline', parsed.data.reason);
}

/** Asks for a revision with a note; HR makes a new version, which goes through approval again. */
export async function requestOfferRevision(
  db: Database,
  actor: Actor,
  raw: z.input<typeof revisionInput>,
) {
  const parsed = revisionInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.offers.invalidResponse');
  return reply(db, actor, parsed.data.offerId, 'request_revision', parsed.data.note);
}
