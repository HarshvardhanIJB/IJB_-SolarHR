import { and, asc, eq, inArray, sql } from '@solarhr/db/orm';
import { notificationDeliveries, notificationDeliveryAttempts, type Database } from '@solarhr/db';
import { systemActor } from '../access/actor';
import { withScope } from '../access/scope';
import { getEnv } from '../env';
import { getChannelSender, type ExternalChannel } from './channels';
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
 */

export interface DispatchResult {
  dispatched: number;
}

/** Claims up to `limit` queued deliveries and hands each to `enqueue`, all or nothing. */
export async function dispatchQueuedDeliveries(
  db: Database,
  input: {
    enqueue: (delivery: { id: string; orgId: string }) => Promise<void>;
    limit?: number;
  },
): Promise<DispatchResult> {
  return db.transaction(async (tx) => {
    const claimed = await tx
      .select({ id: notificationDeliveries.id, orgId: notificationDeliveries.orgId })
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.status, 'queued'))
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

export type DeliveryOutcome = 'sent' | 'retry' | 'failed' | 'skipped';

/** Provider error text for the log: shortened, and dropped if it echoes something sensitive. */
export function safeErrorText(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).slice(0, 300);
  return findSensitiveValue(text) ? '[redacted provider error]' : text;
}

/**
 * Sends one delivery. Already sent or failed deliveries are skipped (safe to run twice). Each
 * attempt is logged; after `max_attempts` failures the delivery is marked `failed`.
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

  const attempt = delivery.attempts + 1;
  const channel = delivery.channel as ExternalChannel;
  let providerMessageId: string | null = null;
  let error: string | null = null;
  try {
    const sender = getChannelSender(
      channel,
      options.production ?? getEnv().NODE_ENV === 'production',
    );
    ({ providerMessageId } = await sender.send({
      deliveryId: delivery.id,
      channel,
      to: delivery.destination,
      subject: delivery.subject,
      body: delivery.body,
    }));
  } catch (caught) {
    error = safeErrorText(caught);
  }

  const outcome: DeliveryOutcome =
    error === null ? 'sent' : attempt >= delivery.maxAttempts ? 'failed' : 'retry';
  const at = now();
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
