import { and, desc, eq, inArray, isNotNull, or, sql } from '@solarhr/db/orm';
import {
  applications,
  jobOpenings,
  offerEvents,
  offerExtensions,
  offerReminders,
  offers,
  offerSettings,
  offerVersions,
  orgs,
  type Database,
} from '@solarhr/db';
import { loadActor, systemActor, withScope, type ScopedSession } from '@solarhr/core';
import { AUDIT, OFFER_MESSAGE_KEYS } from './permissions';
import { orgToday } from './context';
import { messageCandidate, notifyQuietly, offerEvents as events, offerLink } from './notify';
import { cancelSigning } from './signing';
import { isExpired, nextState, remindersDue, validUntilOf, type OfferState } from './state';
import { closeExtensions } from './extensions';
import { beingRevised, REVISION_ROUND } from './seat';
import { addEvent } from './views';
import { usersWithPermissionIn } from './recipients';

/*
 * Expiry and reminders (OFR-06). One sweep, run by the worker, idempotent: an offer is expired by a
 * conditional update (a second run finds nothing to do) and each reminder lead time is recorded once
 * per version (the intervals are data, in `offer_settings`). The date is the organisation's, given by
 * the caller's clock; nothing reads the machine's time zone.
 */

export interface SweepResult {
  expired: number;
  reminded: number;
  errors: number;
}

async function leadsOf(db: Database, orgId: string): Promise<number[]> {
  const [row] = await db.select().from(offerSettings).where(eq(offerSettings.orgId, orgId));
  return row ? [...row.reminderDays] : [];
}

/** Expires what is past its validity date and sends the reminders that are due. */
export async function runOfferSweep(
  db: Database,
  options: { now?: Date } = {},
): Promise<SweepResult> {
  const now = options.now ?? new Date();
  const result: SweepResult = { expired: 0, reminded: 0, errors: 0 };
  const orgRows = await db.select({ id: orgs.id }).from(orgs);
  for (const { id: orgId } of orgRows) {
    const today = await orgToday(db, orgId, now);
    const open = await db
      .select({ id: offers.id, state: offers.state })
      .from(offers)
      .where(
        and(
          eq(offers.orgId, orgId),
          or(
            inArray(offers.state, ['sent', 'revision_requested']),
            and(inArray(offers.state, REVISION_ROUND), beingRevised),
          ),
        ),
      );
    const leads = await leadsOf(db, orgId);
    for (const row of open) {
      try {
        const outcome = await withScope(db, systemActor(orgId), async (s) => {
          // Lock the offer so a candidate's reply and the sweep cannot both win.
          const [offer] = await s.tx
            .select()
            .from(offers)
            .where(eq(offers.id, row.id))
            .for('update');
          if (!offer) return 'none' as const;
          if (REVISION_ROUND.includes(offer.state as OfferState)) {
            await releaseLapsedHold(s, offer.id, today);
            return 'none' as const;
          }
          if (!['sent', 'revision_requested'].includes(offer.state)) return 'none' as const;
          const [version] = await s.tx
            .select()
            .from(offerVersions)
            .where(
              and(
                eq(offerVersions.offerId, offer.id),
                eq(offerVersions.versionNo, offer.currentVersionNo),
              ),
            );
          if (!version) return 'none' as const;
          const validUntil = validUntilOf(version);
          if (isExpired(validUntil, today)) {
            // A longer validity already approved is being printed: it decides, not the old date.
            const [coming] = await s.tx
              .select({ to: offerExtensions.toDate })
              .from(offerExtensions)
              .where(
                and(
                  eq(offerExtensions.offerId, offer.id),
                  inArray(offerExtensions.status, ['approved', 'rendering']),
                ),
              );
            if (offer.state === 'sent' && coming && !isExpired(coming.to, today))
              return 'none' as const;
            const to = nextState(offer.state as OfferState, 'expire')!;
            await s.tx
              .update(offers)
              .set({ state: to, respondedAt: offer.respondedAt ?? now })
              .where(eq(offers.id, offer.id));
            await addEvent(s, {
              offerId: offer.id,
              versionId: version.id,
              kind: 'expired',
              actorKind: 'system',
            });
            await s.audit({
              action: 'offers.offer.expire',
              entityType: AUDIT.offer,
              entityId: offer.id,
              before: { state: offer.state },
              after: { state: to },
              metadata: { versionNo: version.versionNo, validUntil },
            });
            await cancelSigning(s, offer.id, 'The offer passed its validity date.');
            await closeExtensions(s, offer.id);
            const info = await nameAndTitle(s, offer.applicationId);
            await notifyQuietly(
              s,
              events.expired,
              [
                offer.createdBy,
                version.createdBy,
                ...(await usersWithPermissionIn(s, 'offers.offer.manage')),
              ],
              info,
              `/staff/hiring/offers/${offer.applicationId}`,
            );
            return 'expired' as const;
          }
          if (offer.state !== 'sent') return 'none' as const;
          const handled = (
            await s.tx
              .select({ lead: offerReminders.leadDays })
              .from(offerReminders)
              .where(
                and(
                  eq(offerReminders.versionId, version.id),
                  eq(offerReminders.extensionNo, version.extensionNo),
                ),
              )
          ).map((r) => r.lead);
          const plan = remindersDue({ validUntil, today, leads, handled });
          if (plan.handle.length === 0) return 'none' as const;
          for (const lead of plan.handle) {
            await s.tx
              .insert(offerReminders)
              .values({
                orgId,
                offerId: offer.id,
                versionId: version.id,
                leadDays: lead,
                extensionNo: version.extensionNo,
                sent: lead === plan.send,
                handledOn: today,
              })
              .onConflictDoNothing();
          }
          if (plan.send === null) return 'none' as const;
          await addEvent(s, {
            offerId: offer.id,
            versionId: version.id,
            kind: 'reminder_sent',
            actorKind: 'system',
            detail: { leadDays: plan.send },
          });
          const [app] = await s.tx
            .select({ email: applications.email, phone: applications.phone })
            .from(applications)
            .where(eq(applications.id, offer.applicationId));
          const info = await nameAndTitle(s, offer.applicationId);
          const [org] = await s.tx.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, orgId));
          await notifyQuietly(
            s,
            events.reminder,
            [offer.candidateUserId],
            { companyName: org?.name ?? '', openingTitle: info.openingTitle },
            `/candidate/offers/${offer.id}`,
          );
          await sendReminder(db, s, offer, app ?? { email: null, phone: null });
          return 'reminded' as const;
        });
        if (outcome === 'expired') result.expired += 1;
        if (outcome === 'reminded') result.reminded += 1;
      } catch (error) {
        result.errors += 1;
        console.warn(
          `[offers] sweep failed for offer ${row.id}: ${(error as Error).name} ${(error as { code?: string }).code ?? ''}`,
        );
      }
    }
  }
  return result;
}

/**
 * A revision of an offer that has been out keeps its seat only as long as what the candidate had was
 * open: after that the seat is free, and HR's revision carries on as it was.
 */
async function releaseLapsedHold(s: ScopedSession, offerId: string, today: string): Promise<void> {
  const [held] = await s.tx
    .select({ id: offers.id })
    .from(offers)
    .where(and(eq(offers.id, offerId), beingRevised));
  if (!held) return;
  const [had] = await s.tx
    .select()
    .from(offerVersions)
    .where(and(eq(offerVersions.offerId, offerId), isNotNull(offerVersions.sentAt)))
    .orderBy(desc(offerVersions.versionNo))
    .limit(1);
  if (!had) return;
  const validUntil = validUntilOf(had);
  if (!isExpired(validUntil, today)) return;
  await addEvent(s, { offerId, versionId: had.id, kind: 'hold_lapsed', actorKind: 'system' });
  await s.audit({
    action: 'offers.offer.hold_lapsed',
    entityType: AUDIT.offer,
    entityId: offerId,
    metadata: { versionNo: had.versionNo, validUntil },
  });
}

async function nameAndTitle(s: ScopedSession, applicationId: string) {
  const [row] = await s.tx
    .select({ name: applications.fullName, title: jobOpenings.publicTitle })
    .from(applications)
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .where(eq(applications.id, applicationId));
  return { candidateName: row?.name ?? '', openingTitle: row?.title ?? '' };
}

/**
 * The reminder by e-mail or text goes out as the person who sent the offer (the message service
 * records who sent a message). If they have left or lost the permission it is skipped; the reminder
 * in the app has already gone.
 */
async function sendReminder(
  db: Database,
  s: ScopedSession,
  offer: typeof offers.$inferSelect,
  app: { email: string | null; phone: string | null },
): Promise<void> {
  const [sent] = await s.tx
    .select({ actorId: offerEvents.actorId })
    .from(offerEvents)
    .where(and(eq(offerEvents.offerId, offer.id), eq(offerEvents.kind, 'sent')))
    .orderBy(sql`${offerEvents.createdAt} desc`)
    .limit(1);
  if (!sent?.actorId) return;
  const sender = await loadActor(db, { orgId: offer.orgId, userId: sent.actorId });
  if (!sender.active) return;
  await withScope(db, sender, async (inner) => {
    await messageCandidate(
      inner,
      { id: offer.applicationId, email: app.email, phone: app.phone },
      OFFER_MESSAGE_KEYS.reminderEmail,
      { portalLink: offerLink(offer.id) },
    );
  });
}
