import { and, eq } from '@solarhr/db/orm';
import {
  applications,
  offerExtensions,
  offers,
  offerVersions,
  orgs,
  type Database,
} from '@solarhr/db';
import {
  ConflictError,
  DomainError,
  loadActor,
  NotFoundError,
  systemActor,
  withScope,
} from '@solarhr/core';
import { createSigningRequest } from '@solarhr/core/esign';
import { generateDocument } from '@solarhr/core/templates';
import { orgToday } from './context';
import {
  factsOf,
  LETTER_MAX_ATTEMPTS,
  offerMergeData,
  sha256Of,
  type LetterDeps,
  type LetterOutcome,
} from './letter';
import { messageCandidate, notifyQuietly, offerEvents, offerLink } from './notify';
import {
  OFFER_LETTER_DOCUMENT_TYPE,
  OFFER_LETTER_TEMPLATE,
  OFFER_MESSAGE_KEYS,
  OFFER_OWNER_TYPE,
  AUDIT,
} from './permissions';
import { endOfDay } from './send';
import { cancelSigning } from './signing';
import { hashSource, openSource } from './source';
import { addEvent } from './views';

/*
 * The second half of a longer validity: the approved letter printed again with only the date
 * changed, a new signing request on it, and the old one closed with words that say why. The
 * candidate is told after the change is committed.
 */

export const REPLACED_REASON =
  'The date to accept changed, so this signing link is replaced. Open your offer to read the new letter and sign it.';

export async function processExtension(
  db: Database,
  extensionId: string,
  deps: LetterDeps,
): Promise<LetterOutcome> {
  const [claimed] = await db
    .select()
    .from(offerExtensions)
    .where(eq(offerExtensions.id, extensionId));
  if (!claimed) return 'skipped';
  const [mine] = await db
    .update(offerExtensions)
    .set({ status: 'rendering', attempts: claimed.attempts + 1 })
    .where(and(eq(offerExtensions.id, extensionId), eq(offerExtensions.status, 'approved')))
    .returning();
  if (!mine) return 'skipped';
  const orgId = mine.orgId;
  try {
    const applied = await withScope(db, systemActor(orgId), async (s) => {
      const [offer] = await s.tx.select().from(offers).where(eq(offers.id, mine.offerId));
      const [version] = await s.tx
        .select()
        .from(offerVersions)
        .where(eq(offerVersions.id, mine.versionId));
      if (!offer || !version) throw new NotFoundError();
      if (offer.state !== 'sent' || offer.currentVersionNo !== version.versionNo)
        throw new ConflictError('errors.offers.notOpen');
      const { facts, legalEntityId } = await factsOf(s.tx, orgId, offer, {
        ...version,
        extendedUntil: mine.toDate,
      });
      if (!legalEntityId) throw new NotFoundError('errors.offers.noLegalEntity');
      const frozen = version.letterSourceEnc
        ? await openSource(orgId, version.letterSourceEnc)
        : null;
      if (frozen && hashSource(frozen) !== version.letterHash)
        throw new ConflictError('errors.offers.letterChanged');
      const generated = await generateDocument(
        s,
        {
          templateKey: OFFER_LETTER_TEMPLATE,
          // The approved values, with the approved new date.
          data: frozen ? { ...frozen.data, validUntil: mine.toDate } : offerMergeData(facts),
          ...(frozen
            ? {
                content: {
                  templateVersionId: frozen.templateVersionId,
                  bodyHtml: frozen.bodyHtml,
                },
              }
            : {}),
          legalEntityId,
          departmentId: offer.departmentId,
          ownerEntityType: OFFER_OWNER_TYPE,
          ownerEntityId: offer.id,
          subjectUserId: offer.candidateUserId,
          title: `Offer letter · version ${version.versionNo} · open until ${mine.toDate}`,
          documentTypeKey: OFFER_LETTER_DOCUMENT_TYPE,
          issueDate: await orgToday(s.tx, orgId, (deps.now ?? (() => new Date()))()),
          revealSensitive: true,
        },
        deps,
      );

      // Rendering takes a while: the candidate may have answered, so look again under the lock.
      const [locked] = await s.tx
        .select()
        .from(offers)
        .where(eq(offers.id, offer.id))
        .for('update');
      const [still] = await s.tx
        .select({ status: offerExtensions.status })
        .from(offerExtensions)
        .where(eq(offerExtensions.id, mine.id));
      // A newer version may have been approved and sent meanwhile: its request is left alone.
      if (
        locked?.state !== 'sent' ||
        locked.currentVersionNo !== version.versionNo ||
        still?.status !== 'rendering' ||
        !offer.candidateUserId
      )
        throw new ConflictError('errors.offers.notOpen');
      const [org] = await s.tx
        .select({ tz: orgs.timezone, name: orgs.name })
        .from(orgs)
        .where(eq(orgs.id, orgId));
      await cancelSigning(s, offer.id, REPLACED_REASON);
      const request = await createSigningRequest(
        s,
        {
          documentId: generated.documentId,
          versionId: generated.versionId,
          signers: [{ userId: offer.candidateUserId, roleLabel: 'Candidate' }],
          expiresAt: endOfDay(mine.toDate, org?.tz ?? 'Asia/Kolkata'),
          title: 'Offer letter',
        },
        deps,
      );
      await s.tx
        .update(offerVersions)
        .set({
          extendedUntil: mine.toDate,
          extensionNo: version.extensionNo + 1,
          letterDocumentId: generated.documentId,
          letterSha256: await sha256Of(s.tx, generated.versionId),
          signingRequestId: request.id,
        })
        .where(eq(offerVersions.id, version.id));
      await s.tx
        .update(offerExtensions)
        .set({
          status: 'applied',
          previousDocumentId: version.letterDocumentId,
          previousSigningRequestId: version.signingRequestId,
          previousSha256: version.letterSha256,
        })
        .where(eq(offerExtensions.id, mine.id));
      await addEvent(s, {
        offerId: offer.id,
        versionId: version.id,
        kind: 'extended',
        actorKind: 'system',
        detail: { from: mine.fromDate, to: mine.toDate },
      });
      await s.audit({
        action: 'offers.offer.extend',
        entityType: AUDIT.offer,
        entityId: offer.id,
        before: { validUntil: mine.fromDate },
        after: { validUntil: mine.toDate },
        metadata: { extensionId: mine.id, versionNo: version.versionNo },
      });
      const [app] = await s.tx
        .select({ email: applications.email, phone: applications.phone })
        .from(applications)
        .where(eq(applications.id, offer.applicationId));
      await notifyQuietly(
        s,
        offerEvents.extended,
        [offer.candidateUserId],
        {
          companyName: org?.name ?? '',
          openingTitle: facts.positionTitle,
          validUntil: mine.toDate,
        },
        `/candidate/offers/${offer.id}`,
      );
      return {
        offerId: offer.id,
        applicationId: offer.applicationId,
        email: app?.email ?? null,
        phone: app?.phone ?? null,
      };
    });
    // The message goes out as the person who asked for the new date, as a reminder does.
    if (mine.createdBy) await message(db, orgId, mine.createdBy, applied);
    return 'ready';
  } catch (error) {
    const gone = error instanceof DomainError && error.code === 'errors.offers.notOpen';
    const giveUp = error instanceof DomainError || mine.attempts >= LETTER_MAX_ATTEMPTS;
    await db
      .update(offerExtensions)
      .set({ status: gone ? 'cancelled' : giveUp ? 'failed' : 'approved' })
      .where(eq(offerExtensions.id, mine.id));
    console.warn(`[offers] extension ${mine.id} failed: ${(error as Error).name}`);
    return gone ? 'skipped' : giveUp ? 'failed' : 'retry';
  }
}

async function message(
  db: Database,
  orgId: string,
  userId: string,
  to: { offerId: string; applicationId: string; email: string | null; phone: string | null },
): Promise<void> {
  try {
    const sender = await loadActor(db, { orgId, userId });
    if (!sender.active) return;
    await withScope(db, sender, async (s) => {
      await messageCandidate(
        s,
        { id: to.applicationId, email: to.email, phone: to.phone },
        OFFER_MESSAGE_KEYS.extendedEmail,
        { portalLink: offerLink(to.offerId) },
      );
    });
  } catch (error) {
    // The new letter stands; the in-app notice has gone.
    console.warn(`[offers] extension message failed: ${(error as Error).name}`);
  }
}
