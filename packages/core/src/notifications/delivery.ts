import { and, asc, eq, inArray, lte, sql } from '@solarhr/db/orm';
import {
  notificationDeliveries,
  notificationDeliveryAttempts,
  notificationDeliveryExtras,
  type Database,
} from '@solarhr/db';
import { systemActor } from '../access/actor';
import { withScope } from '../access/scope';
import { getEnv } from '../env';
import {
  createDevOutboxSender,
  DeliveryError,
  registeredChannelSender,
  type ExternalChannel,
} from './channels';
import { findSensitiveValue } from './guard';

/*
 * Delivery of external notifications, run by the worker (apps/worker):
 *
 *   notifications.outbox  → dispatchQueuedDeliveries(db, { enqueue })  claims queued rows and
 *                           enqueues one `notifications.deliver` job per row (pg-boss).
 *   notifications.deliver → deliverNotification(db, id)  sends through the channel sender, logs
 *                           the attempt, and returns 'retry' so the job throws and pg-boss retries.
 *
 * The outbox claim reads across orgs on the owner connection (a trusted system job, like
 * loadActor); every write runs in an org-confined scoped transaction as the system actor.
 * Message bodies are never logged.
 *
 * The rules, so that nothing is ever shown as sent that no server accepted:
 *  - A channel with no sender (not set up): its deliveries wait, untouched. One still waiting after
 *    three days is marked not sent, so that old news does not go out the day settings arrive.
 *  - A gateway that needs a registered template and a delivery without one: not sent, and said so.
 *  - A permanent failure is not retried; a temporary one is, up to `max_attempts`.
 *  - A delivery whose job stopped (a crash, a database outage longer than the retries) is not left
 *    waiting for ever: after a day it is marked as not confirmed.
 */

/** How long a delivery waits for its channel to be set up. A delivery mechanic, not a policy. */
export const SETUP_WAIT_DAYS = 3;
const SETUP_WAIT_MS = SETUP_WAIT_DAYS * 24 * 60 * 60 * 1000;

export const externalChannelLabels: Record<ExternalChannel, string> = {
  email: 'E-mail',
  sms: 'SMS',
  whatsapp: 'WhatsApp',
};
const allChannels = Object.keys(externalChannelLabels) as ExternalChannel[];

/** A handed-out delivery nobody has touched for this long has lost its job. */
const LOST_JOB_MS = 24 * 60 * 60 * 1000;
export const LOST_JOB_REASON = 'Not confirmed as sent: the job sending it stopped.';

/** Stored reasons that the screens show as "not sent" rather than as a failure. */
export const NO_TEMPLATE_REASON = 'No template registered.';
export const EMPTY_VALUE_REASON = 'A value the template needs was empty.';
export const notSetUpReason = (channel: ExternalChannel) =>
  `${externalChannelLabels[channel]} is not set up; it waited ${SETUP_WAIT_DAYS} days.`;

export interface DispatchResult {
  dispatched: number;
}

/**
 * The sender of a channel. Outside production an unregistered channel falls back to the dev
 * outbox; in production it has none, and its deliveries wait.
 */
function senderFor(channel: ExternalChannel, production: boolean) {
  return (
    registeredChannelSender(channel) ?? (production ? undefined : createDevOutboxSender(channel))
  );
}

/** Claims up to `limit` queued deliveries and hands each to `enqueue`, all or nothing. */
export async function dispatchQueuedDeliveries(
  db: Database,
  input: {
    enqueue: (delivery: { id: string; orgId: string }) => Promise<void>;
    limit?: number;
    now?: () => Date;
    production?: boolean;
  },
): Promise<DispatchResult> {
  const production = input.production ?? getEnv().NODE_ENV === 'production';
  const able = allChannels.filter((channel) => senderFor(channel, production));
  const unable = allChannels.filter((channel) => !able.includes(channel));
  const at = (input.now ?? (() => new Date()))();
  await db
    .update(notificationDeliveries)
    .set({ status: 'failed', lastError: LOST_JOB_REASON, updatedAt: at })
    .where(
      and(
        eq(notificationDeliveries.status, 'dispatched'),
        lte(notificationDeliveries.updatedAt, new Date(at.getTime() - LOST_JOB_MS)),
      ),
    );
  for (const channel of unable) {
    await db
      .update(notificationDeliveries)
      .set({ status: 'failed', lastError: notSetUpReason(channel), updatedAt: at })
      .where(
        and(
          eq(notificationDeliveries.status, 'queued'),
          eq(notificationDeliveries.channel, channel),
          lte(notificationDeliveries.createdAt, new Date(at.getTime() - SETUP_WAIT_MS)),
        ),
      );
  }
  if (able.length === 0) return { dispatched: 0 };
  return db.transaction(async (tx) => {
    const claimed = await tx
      .select({ id: notificationDeliveries.id, orgId: notificationDeliveries.orgId })
      .from(notificationDeliveries)
      .where(
        and(
          eq(notificationDeliveries.status, 'queued'),
          inArray(notificationDeliveries.channel, able),
        ),
      )
      .orderBy(asc(notificationDeliveries.createdAt))
      .limit(input.limit ?? 100)
      .for('update', { skipLocked: true });
    if (claimed.length === 0) return { dispatched: 0 };
    for (const delivery of claimed) await input.enqueue(delivery);
    await tx
      .update(notificationDeliveries)
      .set({ status: 'dispatched', dispatchedAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(
          eq(notificationDeliveries.status, 'queued'),
          inArray(
            notificationDeliveries.id,
            claimed.map((delivery) => delivery.id),
          ),
        ),
      );
    return { dispatched: claimed.length };
  });
}

export type DeliveryOutcome = 'sent' | 'retry' | 'failed' | 'skipped' | 'waiting';

/** Error text for the log: shortened, and dropped if it echoes something sensitive. */
export function safeErrorText(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).slice(0, 300);
  return findSensitiveValue(text) ? '[redacted provider error]' : text;
}

/**
 * Sends one delivery. Already sent or failed deliveries are skipped (safe to run twice). Each
 * attempt is logged; after `max_attempts` failures, or at once on a permanent one, the delivery is
 * marked `failed`.
 */
export async function deliverNotification(
  db: Database,
  deliveryId: string,
  options: { now?: () => Date; production?: boolean } = {},
): Promise<DeliveryOutcome> {
  const now = options.now ?? (() => new Date());
  const [delivery] = await db
    .select()
    .from(notificationDeliveries)
    .where(eq(notificationDeliveries.id, deliveryId));
  if (!delivery || delivery.status === 'sent' || delivery.status === 'failed') return 'skipped';

  const channel = delivery.channel as ExternalChannel;
  const set = (values: Partial<typeof notificationDeliveries.$inferInsert>) =>
    withScope(db, systemActor(delivery.orgId), async (s) => {
      await s.tx
        .update(notificationDeliveries)
        .set(values)
        .where(
          and(
            eq(notificationDeliveries.orgId, delivery.orgId),
            eq(notificationDeliveries.id, delivery.id),
          ),
        );
    });

  const sender = senderFor(channel, options.production ?? getEnv().NODE_ENV === 'production');
  if (!sender) {
    const expired = now().getTime() - delivery.createdAt.getTime() >= SETUP_WAIT_MS;
    await set(
      expired
        ? { status: 'failed', lastError: notSetUpReason(channel), updatedAt: now() }
        : { status: 'queued', dispatchedAt: null, updatedAt: now() },
    );
    return expired ? 'failed' : 'waiting';
  }
  const [extras] = await db
    .select()
    .from(notificationDeliveryExtras)
    .where(eq(notificationDeliveryExtras.deliveryId, delivery.id));
  if (sender.needsTemplate) {
    const missing = !extras?.templateId
      ? NO_TEMPLATE_REASON
      : extras.templateValues?.includes('')
        ? EMPTY_VALUE_REASON
        : null;
    if (missing) {
      await set({ status: 'failed', lastError: missing, updatedAt: now() });
      return 'skipped';
    }
  }

  const attempt = delivery.attempts + 1;
  let providerMessageId: string | null = null;
  let error: string | null = null;
  let permanent = false;
  try {
    ({ providerMessageId } = await sender.send({
      deliveryId: delivery.id,
      channel,
      to: delivery.destination,
      subject: delivery.subject,
      body: delivery.body,
      ...(extras?.templateId
        ? { template: { id: extras.templateId, values: extras.templateValues ?? [] } }
        : {}),
      ...(extras?.calendar && extras.calendarFilename
        ? { calendar: { filename: extras.calendarFilename, content: extras.calendar } }
        : {}),
    }));
  } catch (caught) {
    error = safeErrorText(caught);
    permanent = caught instanceof DeliveryError && caught.permanent;
  }

  const outcome: DeliveryOutcome =
    error === null ? 'sent' : permanent || attempt >= delivery.maxAttempts ? 'failed' : 'retry';
  const at = now();
  // The attempt and the outcome in one transaction: with one written and not the other, the job
  // would run again and the person get the message twice.
  await withScope(db, systemActor(delivery.orgId), async (s) => {
    await s.tx.insert(notificationDeliveryAttempts).values({
      orgId: delivery.orgId,
      deliveryId: delivery.id,
      attempt,
      outcome: error === null ? 'sent' : 'error',
      error,
      providerMessageId,
      attemptedAt: at,
    });
    await s.tx
      .update(notificationDeliveries)
      .set({
        attempts: attempt,
        status: outcome === 'sent' ? 'sent' : outcome === 'failed' ? 'failed' : 'dispatched',
        lastError: error,
        providerMessageId,
        sentAt: outcome === 'sent' ? at : null,
        updatedAt: at,
      })
      .where(
        and(
          eq(notificationDeliveries.orgId, delivery.orgId),
          eq(notificationDeliveries.id, delivery.id),
        ),
      );
  });
  return outcome;
}
