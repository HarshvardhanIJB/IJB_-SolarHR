import { and, eq } from '@solarhr/db/orm';
import { applications, documentVersions, offers, offerVersions, orgs } from '@solarhr/db';
import { ConflictError, NotFoundError, revealPermission, type ScopedSession } from '@solarhr/core';
import { createSigningRequest } from '@solarhr/core/esign';
import { requestDownload, type DocumentDeps } from '@solarhr/core/documents';
import { AUDIT, OFFER_MESSAGE_KEYS, offersPermissions as p } from './permissions';
import {
  loadApplicationUnscoped,
  orgToday,
  requirePermission,
  requireStaff,
  trustedSession,
} from './context';
import {
  messageCandidateWithReason,
  notifyQuietly,
  offerEvents,
  offerLink,
  type CandidateNotice,
} from './notify';
import { refusalEvents } from './refusals';
import { lockSeat, requireSeatFree, seatFilled } from './seat';
import { nextState, validUntilOf, type OfferState } from './state';
import { addEvent, canActOn, currentVersion, loadOfferRow, versionsOf } from './views';

/*
 * Sending (OFR-05). The letter is sent through WP-14's message service (an e-mail template and an
 * SMS one, data) and the candidate is told in the app; HR can also copy the link to share it some
 * other way (for example in WhatsApp). The link is the candidate's own offer page, which only the
 * candidate the offer belongs to can open after signing in with their phone.
 */

/** The instant a validity date ends in the organisation's time zone (the start of the next day). */
export function endOfDay(date: string, timeZone: string): Date {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const wall = next.toISOString().slice(0, 10);
  // Find the offset of the zone at that wall time: format a guess and compare.
  const guess = Date.parse(`${wall}T00:00:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(guess));
  const get = (type: string) => Number(parts.find((x) => x.type === type)!.value);
  const shown = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return new Date(guess - (shown - guess));
}

export interface SendResult {
  offerId: string;
  link: string;
  email: CandidateNotice;
  sms: CandidateNotice;
  /** Why a message was refused (the error's code), when one was: shown to HR on the offer. */
  refusedReason: string | null;
}

async function orgZone(s: ScopedSession): Promise<string> {
  const [org] = await s.tx
    .select({ tz: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return org?.tz ?? 'Asia/Kolkata';
}

/**
 * Sends the approved offer: opens the signing request for the candidate (the signer), moves the offer
 * to `sent`, and tells the candidate by e-mail and SMS (from the organisation's templates) and in the
 * app. Needs the letter to be ready and the candidate to have an account (they sign in to sign).
 */
export async function sendOffer(
  s: ScopedSession,
  offerId: string,
  deps: DocumentDeps = {},
): Promise<SendResult> {
  const userId = requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const offer = await loadOfferRow(s, offerId, p['offers.offer.manage'], { lock: true });
  if (offer.state !== 'approved') throw new ConflictError('errors.offers.notApproved');
  const version = await currentVersion(s, offer, { lock: true });
  if (version.status !== 'approved') throw new ConflictError('errors.offers.notApproved');
  if (version.letterState !== 'ready' || !version.letterDocumentId)
    throw new ConflictError('errors.offers.letterNotReady');
  if (!offer.candidateUserId) throw new ConflictError('errors.offers.noCandidateAccount');
  const today = await orgToday(s.tx, s.actor.orgId);
  if (validUntilOf(version) < today) throw new ConflictError('errors.offers.validityPast');
  await lockSeat(s, offer.positionId);
  await requireSeatFree(s, offer);
  if (await seatFilled(s, offer.positionId, version.joiningDate, today))
    throw new ConflictError('errors.offers.seatFilled');
  // Only the very bytes printed from what was approved are sent for signature.
  let documentVersionId: string | undefined;
  if (version.letterSha256) {
    const [printed] = await s.tx
      .select({ id: documentVersions.id })
      .from(documentVersions)
      .where(
        and(
          eq(documentVersions.documentId, version.letterDocumentId),
          eq(documentVersions.sha256, version.letterSha256),
        ),
      );
    if (!printed) throw new ConflictError('errors.offers.letterChanged');
    documentVersionId = printed.id;
  }

  const zone = await orgZone(s);
  const system = trustedSession(s);
  const request = await createSigningRequest(
    system,
    {
      documentId: version.letterDocumentId,
      ...(documentVersionId ? { versionId: documentVersionId } : {}),
      signers: [{ userId: offer.candidateUserId, roleLabel: 'Candidate' }],
      expiresAt: endOfDay(validUntilOf(version), zone),
      title: 'Offer letter',
    },
    deps,
  );
  const now = new Date();
  await s.tx
    .update(offerVersions)
    .set({ signingRequestId: request.id, sentAt: now, updatedBy: userId })
    .where(eq(offerVersions.id, version.id));
  const to = nextState(offer.state as OfferState, 'send')!;
  await s.tx
    .update(offers)
    .set({ state: to, sentAt: now, updatedBy: userId })
    .where(eq(offers.id, offer.id));
  await addEvent(s, {
    offerId: offer.id,
    versionId: version.id,
    kind: 'sent',
    detail: { versionNo: version.versionNo, signingReference: request.reference },
  });
  await s.audit({
    action: 'offers.offer.send',
    entityType: AUDIT.offer,
    entityId: offer.id,
    before: { state: offer.state },
    after: { state: to },
    metadata: { versionNo: version.versionNo, signingRequestId: request.id },
  });

  const app = await loadApplicationUnscoped(s.tx, s.actor.orgId, offer.applicationId);
  const [row] = await s.tx
    .select({ email: applications.email, phone: applications.phone })
    .from(applications)
    .where(eq(applications.id, offer.applicationId));
  const link = offerLink(offer.id);
  const extra = { portalLink: link };
  const email = await messageCandidateWithReason(
    s,
    { id: offer.applicationId, email: row?.email ?? null, phone: row?.phone ?? null },
    OFFER_MESSAGE_KEYS.sentEmail,
    extra,
  );
  // A candidate with an e-mail address also gets the short text when the organisation has one. With
  // no address given here, the helper takes the `_sms` template of the same key.
  const sms = row?.phone
    ? await messageCandidateWithReason(
        s,
        { id: offer.applicationId, email: null, phone: row.phone },
        OFFER_MESSAGE_KEYS.sentEmail,
        extra,
      )
    : { notice: 'no_address' as CandidateNotice, reason: null };
  // Why a message was refused stays on the offer, with the error's code, for the trail.
  for (const refusal of refusalEvents({ email, sms })) {
    await addEvent(s, {
      offerId: offer.id,
      versionId: version.id,
      kind: 'message_refused',
      detail: { channel: refusal.channel, reason: refusal.reason },
    });
  }
  await notifyQuietly(
    s,
    offerEvents.sent,
    [offer.candidateUserId],
    { companyName: 'Your prospective employer', openingTitle: app.openingTitle },
    `/candidate/offers/${offer.id}`,
  );
  return {
    offerId: offer.id,
    link,
    email: email.notice,
    sms: sms.notice,
    refusedReason: email.reason ?? sms.reason,
  };
}

/** The candidate's own link, to copy and share (for example in WhatsApp). Logged on the offer. */
export async function getShareLink(s: ScopedSession, offerId: string): Promise<{ link: string }> {
  requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const offer = await loadOfferRow(s, offerId, p['offers.offer.manage']);
  if (offer.state !== 'sent') throw new ConflictError('errors.offers.notSent');
  await addEvent(s, { offerId: offer.id, kind: 'link_copied' });
  return { link: offerLink(offer.id) };
}

/**
 * A short-lived link to the PDF of one version for staff: the person who built it, or anyone who may
 * reveal pay in scope. The letter holds the amounts, so each view is an audited event on the offer.
 */
export async function getLetterLink(
  s: ScopedSession,
  offerId: string,
  input: { versionNo?: number | undefined; reason?: string | undefined } = {},
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  requireStaff(s);
  requirePermission(s, p['offers.offer.read']);
  const offer = await loadOfferRow(s, offerId, p['offers.offer.read']);
  const mayManage = await canActOn(s, p['offers.offer.manage'], offer);
  const mayReveal = await canActOn(s, revealPermission('salary'), offer);
  if (!mayManage && !mayReveal) throw new NotFoundError();
  const versions = await versionsOf(s, offer.id);
  const version = versions.find((v) => v.versionNo === (input.versionNo ?? offer.currentVersionNo));
  if (!version?.letterDocumentId) throw new NotFoundError('errors.offers.noLetter');
  const reason = (input.reason ?? 'view letter').trim().slice(0, 200);
  await s.audit({
    action: 'reveal',
    entityType: AUDIT.offer,
    entityId: offer.id,
    metadata: { field: 'letter', kind: 'salary', versionNo: version.versionNo, reason },
  });
  await addEvent(s, { offerId: offer.id, versionId: version.id, kind: 'letter_viewed' });
  const download = await requestDownload(trustedSession(s), version.letterDocumentId, {}, deps);
  return { url: download.url, fileName: download.fileName };
}
