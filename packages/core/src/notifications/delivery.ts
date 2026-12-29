import {
  and,
  asc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  or,
  sql,
} from '@solarhr/db/orm';
import {
  notificationChannelPauses,
  notificationChannelTemplates,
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
 *  - A failure of our setup (key, address, an answer we cannot read) pauses the channel. Its
 *    deliveries wait in the same three days until a test message gets through. An outage pauses it
 *    for a quarter of an hour once the retries are used up.
 *  - A refusal of this recipient or content is not retried.
 *  - A gateway that needs a registered template and a delivery without one: not sent, and said so.
 *  - An attempt that may have gone out (no answer in time, or a crash before the result was
 *    written) is tried once more with the same message id, then left as not confirmed. A provider
 *    that ignores that id can therefore get the message twice, not five times.
 *  - A delivery whose job stopped before anything was tried is put back in the queue.
 */

/** How long a delivery waits for its channel. A delivery mechanic, not a policy. */
export const SETUP_WAIT_DAYS = 3;
const WAIT_MS = SETUP_WAIT_DAYS * 24 * 60 * 60 * 1000;
/** A handed-out delivery nobody has touched for this long has lost its job. */
const LOST_JOB_MS = 24 * 60 * 60 * 1000;
/** A send marked as under way this recently is another job's, still running. */
const SENDING_MS = 2 * 60 * 1000;
/** How long an outage pauses a channel. */
const OUTAGE_PAUSE_MS = 15 * 60 * 1000;

/** The test message's own key: not an event. It goes even while its channel is paused. */
export const TEST_EVENT_KEY = 'core.notifications.test';

export const externalChannelLabels: Record<ExternalChannel, string> = {
  email: 'E-mail',
  sms: 'SMS',
  whatsapp: 'WhatsApp',
};
const allChannels = Object.keys(externalChannelLabels) as ExternalChannel[];

/* Stored reasons. Those beginning "Not sent" never reached a server. */
export const NO_TEMPLATE_REASON = 'No template registered.';
export const EMPTY_VALUE_REASON = 'A value the template needs was empty.';
export const SENSITIVE_VALUE_REASON = 'A value the template needs looked sensitive.';
export const LOST_JOB_REASON = 'Not confirmed as sent: the job sending it stopped.';
export const notSetUpReason = (channel: ExternalChannel) =>
  `Not sent: ${externalChannelLabels[channel]} was not set up for ${SETUP_WAIT_DAYS} days.`;
export const pausedReason = (channel: ExternalChannel, why: string) =>
  `Not sent: ${externalChannelLabels[channel]} was paused for ${SETUP_WAIT_DAYS} days. ${why}`;

/** Whether a delivery is still young enough to wait, or to be sent again. */
export const insideWaitWindow = (createdAt: Date, now: Date) =>
  now.getTime() - createdAt.getTime() < WAIT_MS;

/** A pause in force at `at`. */
export const pauseInForce = (at: Date) =>
  or(isNull(notificationChannelPauses.resumeAfter), gt(notificationChannelPauses.resumeAfter, at));

export interface DispatchResult {
  dispatched: number;
  /** Deliveries this run marked not sent, by channel and reason: counts only. */
  marked?: { channel: ExternalChannel; reason: string; count: number }[];
  /** Deliveries put back after their job was lost with nothing tried. */
  requeued?: number;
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
  const at = (input.now ?? (() => new Date()))();
  const expired = lte(notificationDeliveries.createdAt, new Date(at.getTime() - WAIT_MS));
  const marked: NonNullable<DispatchResult['marked']> = [];
  const markFailed = async (
    channel: ExternalChannel,
    reason: string,
    where: ReturnType<typeof and>,
  ) => {
    const rows = await db
      .update(notificationDeliveries)
      .set({ status: 'failed', lastError: reason, updatedAt: at })
      .where(and(eq(notificationDeliveries.channel, channel), where))
      .returning({ id: notificationDeliveries.id });
    if (rows.length) marked.push({ channel, reason, count: rows.length });
  };

  // Lost jobs. One with a send under way may have gone out; any other is simply queued again.
  const lost = and(
    eq(notificationDeliveries.status, 'dispatched'),
    lte(notificationDeliveries.updatedAt, new Date(at.getTime() - LOST_JOB_MS)),
  );
  for (const channel of allChannels) {
    await markFailed(
      channel,
      LOST_JOB_REASON,
      and(
        lost,
        exists(
          db
            .select({ id: notificationDeliveryExtras.deliveryId })
            .from(notificationDeliveryExtras)
            .where(
              and(
                eq(notificationDeliveryExtras.deliveryId, notificationDeliveries.id),
                isNotNull(notificationDeliveryExtras.sendingSince),
              ),
            ),
        ),
      ),
    );
  }
  const requeued = await db
    .update(notificationDeliveries)
    .set({ status: 'queued', dispatchedAt: null, updatedAt: at })
    .where(lost)
    .returning({ id: notificationDeliveries.id });

  // Waiting too long: on a channel that is not set up, or on a paused one.
  const queued = eq(notificationDeliveries.status, 'queued');
  for (const channel of allChannels.filter((c) => !able.includes(c))) {
    await markFailed(channel, notSetUpReason(channel), and(queued, expired));
  }
  const pauses = await db.select().from(notificationChannelPauses).where(pauseInForce(at));
  for (const pause of pauses) {
    const channel = pause.channel as ExternalChannel;
    await markFailed(
      channel,
      pausedReason(channel, pause.reason),
      and(
        queued,
        expired,
        eq(notificationDeliveries.orgId, pause.orgId),
        ne(notificationDeliveries.eventKey, TEST_EVENT_KEY),
      ),
    );
  }

  const result = (dispatched: number): DispatchResult => ({
    dispatched,
    ...(marked.length ? { marked } : {}),
    ...(requeued.length ? { requeued: requeued.length } : {}),
  });
  if (able.length === 0) return result(0);
  const dispatched = await db.transaction(async (tx) => {
    const claimed = await tx
      .select({ id: notificationDeliveries.id, orgId: notificationDeliveries.orgId })
      .from(notificationDeliveries)
      .where(
        and(
          queued,
          inArray(notificationDeliveries.channel, able),
          or(
            eq(notificationDeliveries.eventKey, TEST_EVENT_KEY),
            notExists(
              tx
                .select({ channel: notificationChannelPauses.channel })
                .from(notificationChannelPauses)
                .where(
                  and(
                    eq(notificationChannelPauses.orgId, notificationDeliveries.orgId),
                    eq(notificationChannelPauses.channel, notificationDeliveries.channel),
                    pauseInForce(at),
                  ),
                ),
            ),
          ),
        ),
      )
      .orderBy(asc(notificationDeliveries.createdAt))
      .limit(input.limit ?? 100)
      .for('update', { skipLocked: true });
    if (claimed.length === 0) return 0;
    for (const delivery of claimed) await input.enqueue(delivery);
    await tx
      .update(notificationDeliveries)
      .set({ status: 'dispatched', dispatchedAt: sql`now()`, updatedAt: at })
      .where(
        and(
          queued,
          inArray(
            notificationDeliveries.id,
            claimed.map((delivery) => delivery.id),
          ),
        ),
      );
    return claimed.length;
  });
  return result(dispatched);
}

export type DeliveryOutcome = 'sent' | 'retry' | 'failed' | 'skipped' | 'waiting' | 'not_sent';

/** Error text for the log: shortened, and dropped if it echoes something sensitive. */
export function safeErrorText(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).slice(0, 300);
  return findSensitiveValue(text) ? '[redacted provider error]' : text;
}

/**
 * Sends one delivery. Already sent or failed deliveries are skipped (safe to run twice). Each
 * attempt is logged; what a failure does to the delivery and to its channel is in the rules above.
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
  const test = delivery.eventKey === TEST_EVENT_KEY;
  const thisDelivery = and(
    eq(notificationDeliveries.orgId, delivery.orgId),
    eq(notificationDeliveries.id, delivery.id),
  );
  const set = (values: Partial<typeof notificationDeliveries.$inferInsert>) =>
    withScope(db, systemActor(delivery.orgId), async (s) => {
      await s.tx.update(notificationDeliveries).set(values).where(thisDelivery);
    });
  const hold = async (expiredReason: string) => {
    const expired = !insideWaitWindow(delivery.createdAt, now());
    await set(
      expired
        ? { status: 'failed', lastError: expiredReason, updatedAt: now() }
        : { status: 'queued', dispatchedAt: null, updatedAt: now() },
    );
    return expired ? 'failed' : 'waiting';
  };

  const sender = senderFor(channel, options.production ?? getEnv().NODE_ENV === 'production');
  if (!sender) return hold(notSetUpReason(channel));
  if (!test) {
    const [pause] = await db
      .select()
      .from(notificationChannelPauses)
      .where(
        and(
          eq(notificationChannelPauses.orgId, delivery.orgId),
          eq(notificationChannelPauses.channel, channel),
          pauseInForce(now()),
        ),
      );
    if (pause) return hold(pausedReason(channel, pause.reason));
  }
  const [extras] = await db
    .select()
    .from(notificationDeliveryExtras)
    .where(eq(notificationDeliveryExtras.deliveryId, delivery.id));

  let template: { id: string; values: string[] } | undefined;
  if (sender.needsTemplate) {
    const [registered] = await db
      .select()
      .from(notificationChannelTemplates)
      .where(
        and(
          eq(notificationChannelTemplates.orgId, delivery.orgId),
          eq(notificationChannelTemplates.eventKey, delivery.eventKey),
          eq(notificationChannelTemplates.channel, channel),
        ),
      );
    const values = registered?.variables.map((name) => extras?.templateVars?.[name] ?? '') ?? [];
    const missing = !registered
      ? NO_TEMPLATE_REASON
      : values.includes('')
        ? EMPTY_VALUE_REASON
        : // Checked when the notice was raised, and again for each value that leaves.
          values.some((value) => findSensitiveValue(value))
          ? SENSITIVE_VALUE_REASON
          : null;
    if (missing) {
      await set({ status: 'failed', lastError: missing, updatedAt: now() });
      console.warn(`[delivery] ${channel} not sent: ${missing} (delivery ${delivery.id})`);
      return 'not_sent';
    }
    template = { id: registered!.templateId, values };
  }

  // Mark the send as under way before anything leaves, so that a crash cannot pass unnoticed.
  const claim = await withScope(db, systemActor(delivery.orgId), async (s) => {
    const [row] = await s.tx
      .select({ status: notificationDeliveries.status })
      .from(notificationDeliveries)
      .where(thisDelivery)
      .for('update');
    if (!row || row.status === 'sent' || row.status === 'failed') return 'taken' as const;
    const [mark] = await s.tx
      .select()
      .from(notificationDeliveryExtras)
      .where(eq(notificationDeliveryExtras.deliveryId, delivery.id));
    const since = mark?.sendingSince;
    if (since && now().getTime() - since.getTime() < SENDING_MS) return 'taken' as const;
    const unconfirmed = (mark?.unconfirmed ?? 0) + (since ? 1 : 0);
    if (unconfirmed >= 2) {
      await s.tx
        .update(notificationDeliveries)
        .set({ status: 'failed', lastError: LOST_JOB_REASON, updatedAt: now() })
        .where(thisDelivery);
      return 'lost' as const;
    }
    await s.tx
      .insert(notificationDeliveryExtras)
      .values({ deliveryId: delivery.id, orgId: delivery.orgId, sendingSince: now(), unconfirmed })
      .onConflictDoUpdate({
        target: notificationDeliveryExtras.deliveryId,
        set: { sendingSince: now(), unconfirmed },
      });
    return { unconfirmed };
  });
  if (claim === 'taken') return 'skipped';
  if (claim === 'lost') return 'failed';

  const attempt = delivery.attempts + 1;
  let providerMessageId: string | null = null;
  let error: string | null = null;
  let kind: DeliveryError['kind'] | null = null;
  try {
    ({ providerMessageId } = await sender.send({
      deliveryId: delivery.id,
      channel,
      to: delivery.destination,
      subject: delivery.subject,
      body: delivery.body,
      ...(template ? { template } : {}),
      ...(extras?.calendar && extras.calendarFilename
        ? { calendar: { filename: extras.calendarFilename, content: extras.calendar } }
        : {}),
    }));
  } catch (caught) {
    error = safeErrorText(caught);
    kind = caught instanceof DeliveryError ? caught.kind : null;
  }

  const unconfirmed = claim.unconfirmed + (kind === 'timeout' ? 1 : 0);
  const at = now();
  let outcome: DeliveryOutcome;
  /** Set when the channel is to be paused; `resumeAfter` null: until a test gets through. */
  let pause: { resumeAfter: Date | null } | undefined;
  const usedUp = attempt % delivery.maxAttempts === 0;
  if (error === null) outcome = 'sent';
  else if (kind === 'message') outcome = 'failed';
  else if (kind === 'unrecognised') {
    outcome = 'failed';
    pause = { resumeAfter: null };
  } else if (kind === 'timeout') outcome = unconfirmed >= 2 ? 'failed' : 'retry';
  else if (kind === 'channel') {
    outcome = 'waiting';
    pause = { resumeAfter: null };
  } else if (kind === 'temporary') {
    outcome = usedUp ? 'waiting' : 'retry';
    if (usedUp) pause = { resumeAfter: new Date(at.getTime() + OUTAGE_PAUSE_MS) };
  } else outcome = attempt >= delivery.maxAttempts ? 'failed' : 'retry';
  // A test message never waits: it is the way out of a pause, and its answer is wanted now.
  if (test) {
    pause = undefined;
    if (outcome === 'waiting') outcome = 'failed';
  }

  // The attempt, the outcome and the pause in one transaction.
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
        status:
          outcome === 'sent' || outcome === 'failed'
            ? outcome
            : outcome === 'waiting'
              ? 'queued'
              : 'dispatched',
        lastError: error,
        providerMessageId,
        sentAt: outcome === 'sent' ? at : null,
        updatedAt: at,
      })
      .where(thisDelivery);
    await s.tx
      .update(notificationDeliveryExtras)
      .set({ sendingSince: null, unconfirmed })
      .where(eq(notificationDeliveryExtras.deliveryId, delivery.id));
    if (pause) {
      const values = { reason: error!, pausedAt: at, resumeAfter: pause.resumeAfter };
      await s.tx
        .insert(notificationChannelPauses)
        .values({ orgId: delivery.orgId, channel, ...values })
        .onConflictDoUpdate({
          target: [notificationChannelPauses.orgId, notificationChannelPauses.channel],
          set: values,
        });
    }
    if (test && outcome === 'sent') {
      await s.tx
        .delete(notificationChannelPauses)
        .where(
          and(
            eq(notificationChannelPauses.orgId, delivery.orgId),
            eq(notificationChannelPauses.channel, channel),
          ),
        );
    }
  });
  if (pause) console.warn(`[delivery] ${channel} paused: ${error}`);
  return outcome;
}
