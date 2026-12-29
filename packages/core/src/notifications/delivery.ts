import { and, asc, eq, inArray, lte, ne, notExists, or, sql } from '@solarhr/db/orm';
import {
  notificationChannelStates,
  notificationChannelTemplates,
  notificationDeliveries,
  notificationDeliveryAttempts,
  notificationDeliveryExtras,
  type Database,
} from '@solarhr/db';
import { systemActor } from '../access/actor';
import { withScope, type ScopedSession } from '../access/scope';
import { getEnv } from '../env';
import {
  createDevOutboxSender,
  DeliveryError,
  registeredChannelSender,
  type ExternalChannel,
} from './channels';
import {
  channelPausedNotice,
  EMPTY_VALUE_REASON,
  externalChannelLabels,
  insideWaitWindow,
  LOST_JOB_REASON,
  mayHaveGone,
  messagesExpiringNotice,
  NO_TEMPLATE_REASON,
  notSetUpReason,
  pausedReason,
  pauseInForce,
  REQUEUED_TOO_OFTEN_REASON,
  SENSITIVE_VALUE_REASON,
  STOPPED_REASON,
  tellAdministrators,
  TEST_EVENT_KEY,
  TOO_OLD_REASON,
  TOO_OLD_UNCONFIRMED_REASON,
  WAIT_MS,
} from './delivery-rules';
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
 *  - A channel with no sender (not set up): its deliveries wait, untouched.
 *  - Nothing older than three days goes out, however it came to wait: it is marked not sent, or
 *    not confirmed when something may already have left.
 *  - A refusal of this recipient or content is not retried.
 *  - A failure that looks like our setup (key, address, an unreadable answer), an outage or no
 *    answer at all holds or fails that delivery only. The channel pauses when a SECOND delivery,
 *    to someone else, fails such a way with no success between, or when a test message fails. So
 *    one bad message can never stop the rest. A pause for an outage or silence ends by itself; any
 *    other ends with a test that gets through. A delivery that was part of a pause and is refused
 *    for our setup again after the channel has worked is failed for good.
 *  - A delivery a person has stopped stays stopped: nothing queues it again, and only a send that
 *    did go through changes what it says.
 *  - A gateway that needs a registered template and a delivery without one: not sent, and said so.
 *  - An attempt that may have gone out (no answer in time, or a crash before the result was
 *    written) is tried once more with the same message id, then left as not confirmed. A provider
 *    that ignores that id can therefore get the message twice.
 *  - A delivery whose job stopped before anything was tried is put back in the queue, three times
 *    at most.
 */

/** A handed-out delivery nobody has touched for this long has lost its job. */
const LOST_JOB_MS = 24 * 60 * 60 * 1000;
/** A send marked as under way this recently is another job's, or one that just crashed. */
const SENDING_MS = 2 * 60 * 1000;
/** How long an outage pauses a channel. */
const OUTAGE_PAUSE_MS = 15 * 60 * 1000;
/** Administrators are told this long before waiting messages are dropped, at most once a day. */
const WARN_AHEAD_MS = 24 * 60 * 60 * 1000;
const WARN_AGAIN_MS = 24 * 60 * 60 * 1000;
const MAX_REQUEUES = 3;

const allChannels = Object.keys(externalChannelLabels) as ExternalChannel[];

export interface DispatchResult {
  dispatched: number;
  /** Deliveries this run marked not sent or not confirmed, by channel and reason: counts only. */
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
  const queued = eq(notificationDeliveries.status, 'queued');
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
  /** Too old: what may have left is said to be unconfirmed, the rest not sent. */
  const expire = async (
    channel: ExternalChannel,
    reason: string,
    where: ReturnType<typeof and>,
  ) => {
    await markFailed(channel, TOO_OLD_UNCONFIRMED_REASON, and(where, mayHaveGone));
    await markFailed(channel, reason, where);
  };

  // Lost jobs. One with a send under way may have gone out; any other is queued again.
  const lost = and(
    eq(notificationDeliveries.status, 'dispatched'),
    lte(notificationDeliveries.updatedAt, new Date(at.getTime() - LOST_JOB_MS)),
  );
  const underWay = sql`exists (
    select 1 from ${notificationDeliveryExtras} x
     where x.delivery_id = ${notificationDeliveries.id} and x.sending_since is not null)`;
  const requeuedOften = sql`exists (
    select 1 from ${notificationDeliveryExtras} x
     where x.delivery_id = ${notificationDeliveries.id} and x.requeues >= ${MAX_REQUEUES})`;
  for (const channel of allChannels) {
    await markFailed(channel, LOST_JOB_REASON, and(lost, underWay));
    await markFailed(channel, REQUEUED_TOO_OFTEN_REASON, and(lost, requeuedOften));
    await expire(channel, TOO_OLD_REASON, and(lost, expired));
  }
  const requeued = await db
    .update(notificationDeliveries)
    .set({ status: 'queued', dispatchedAt: null, updatedAt: at })
    .where(lost)
    .returning({ id: notificationDeliveries.id, orgId: notificationDeliveries.orgId });
  for (const row of requeued) {
    await db
      .insert(notificationDeliveryExtras)
      .values({ deliveryId: row.id, orgId: row.orgId, requeues: 1 })
      .onConflictDoUpdate({
        target: notificationDeliveryExtras.deliveryId,
        set: { requeues: sql`${notificationDeliveryExtras.requeues} + 1` },
      });
  }

  // Waiting too long, with the most telling reason first.
  for (const channel of allChannels.filter((c) => !able.includes(c))) {
    await expire(channel, notSetUpReason(channel), and(queued, expired));
  }
  const pauses = await db.select().from(notificationChannelStates).where(pauseInForce(at));
  for (const pause of pauses) {
    const channel = pause.channel as ExternalChannel;
    const waiting = and(
      queued,
      eq(notificationDeliveries.orgId, pause.orgId),
      eq(notificationDeliveries.channel, channel),
      ne(notificationDeliveries.eventKey, TEST_EVENT_KEY),
    );
    await expire(channel, pausedReason(channel, pause.reason ?? ''), and(waiting, expired));
    // Once per pause, and however often a channel pauses, at most once a day.
    const { warnedAt, pausedAt } = pause;
    if (warnedAt && (warnedAt >= pausedAt! || at.getTime() - warnedAt.getTime() < WARN_AGAIN_MS)) {
      continue;
    }
    const [soon] = await db
      .select({ id: notificationDeliveries.id })
      .from(notificationDeliveries)
      .where(
        and(
          waiting,
          lte(notificationDeliveries.createdAt, new Date(at.getTime() - WAIT_MS + WARN_AHEAD_MS)),
        ),
      )
      .limit(1);
    if (!soon) continue;
    await withScope(db, systemActor(pause.orgId), async (s) => {
      await tellAdministrators(s, messagesExpiringNotice, channel);
      await s.tx
        .update(notificationChannelStates)
        .set({ warnedAt: at })
        .where(
          and(
            eq(notificationChannelStates.orgId, pause.orgId),
            eq(notificationChannelStates.channel, channel),
          ),
        );
    });
  }
  for (const channel of able) await expire(channel, TOO_OLD_REASON, and(queued, expired));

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
                .select({ channel: notificationChannelStates.channel })
                .from(notificationChannelStates)
                .where(
                  and(
                    eq(notificationChannelStates.orgId, notificationDeliveries.orgId),
                    eq(notificationChannelStates.channel, notificationDeliveries.channel),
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

type Delivery = typeof notificationDeliveries.$inferSelect;
type Extras = typeof notificationDeliveryExtras.$inferSelect;

interface Attempt {
  error: string | null;
  failure: DeliveryError | null;
  unconfirmed: number;
}

/**
 * What an attempt means for its delivery and its channel, decided with the channel's row locked,
 * and written together with the attempt.
 */
async function settle(
  s: ScopedSession,
  delivery: Delivery,
  extras: Extras | undefined,
  { error, failure, unconfirmed }: Attempt,
  providerMessageId: string | null,
  at: Date,
): Promise<DeliveryOutcome> {
  const { orgId } = delivery;
  const channel = delivery.channel as ExternalChannel;
  const test = delivery.eventKey === TEST_EVENT_KEY;
  const ofChannel = and(
    eq(notificationChannelStates.orgId, orgId),
    eq(notificationChannelStates.channel, channel),
  );
  await s.tx.insert(notificationChannelStates).values({ orgId, channel }).onConflictDoNothing();
  const [state] = await s.tx
    .select()
    .from(notificationChannelStates)
    .where(ofChannel)
    .for('update');
  // Locked after the channel's row, always in that order: a person may be stopping it just now.
  const [current] = await s.tx
    .select({ status: notificationDeliveries.status })
    .from(notificationDeliveries)
    .where(and(eq(notificationDeliveries.orgId, orgId), eq(notificationDeliveries.id, delivery.id)))
    .for('update');

  const attempt = delivery.attempts + 1;
  const kind = failure?.kind ?? null;
  const usedUp = attempt >= delivery.maxAttempts;
  const maybeSent = Boolean(extras?.maybeSent) || Boolean(failure?.maybeSent);
  /** The refusals that are about us, as opposed to the server being away. */
  const aboutSetup = kind === 'channel' || kind === 'unrecognised';
  /** What this delivery does on its own, whatever it says about the channel. */
  const alone =
    kind === 'unrecognised' || (kind === 'timeout' ? unconfirmed >= 2 : usedUp)
      ? 'failed'
      : 'retry';
  let outcome: DeliveryOutcome;
  let reason = error;
  let heldAt = extras?.heldAt ?? null;
  const channelChange: Partial<typeof notificationChannelStates.$inferInsert> = {};
  let pause: { resumeAfter: Date | null } | undefined;
  const pauseFor = {
    resumeAfter:
      kind === 'temporary' || kind === 'timeout' ? new Date(at.getTime() + OUTAGE_PAUSE_MS) : null,
  };
  let witness: string | null = null;

  if (error === null) {
    outcome = 'sent';
    channelChange.lastSuccessAt = at;
    channelChange.suspectDeliveryId = null;
    // A pause whose time has passed is over once something gets through.
    const over = state!.resumeAfter !== null && state!.resumeAfter <= at;
    if (test || over) {
      Object.assign(channelChange, { pausedAt: null, reason: null, resumeAfter: null });
    }
    if (test) Object.assign(channelChange, { warnedAt: null, testConfirmedAt: at });
  } else if (kind === 'message') outcome = 'failed';
  else if (kind === null) outcome = usedUp ? 'failed' : 'retry';
  else if (test) {
    // A failed test says the channel does not work: its answer is wanted now.
    outcome = kind === 'temporary' && !usedUp ? 'retry' : alone;
    if (outcome === 'failed') pause = pauseFor;
    if (failure?.shape) reason = `${error} Reply fields: ${failure.shape}.`;
  } else if (aboutSetup && heldAt && state!.lastSuccessAt && state!.lastSuccessAt > heldAt) {
    // The channel has worked since it was held with this one: the fault is this message's.
    outcome = 'failed';
    reason = `Refused after the channel resumed. ${error}`;
  } else {
    if (state!.suspectDeliveryId && state!.suspectDeliveryId !== delivery.id) {
      const [other] = await s.tx
        .select({ destination: notificationDeliveries.destination })
        .from(notificationDeliveries)
        .where(eq(notificationDeliveries.id, state!.suspectDeliveryId));
      // Two messages to one bad recipient prove nothing about the channel.
      if (other && other.destination !== delivery.destination) witness = state!.suspectDeliveryId;
    }
    if (witness) {
      pause = pauseFor;
      heldAt = at;
      // Held with the rest, unless it may already have gone: then it keeps to its own count.
      outcome =
        kind === 'timeout' || kind === 'unrecognised' || (maybeSent && usedUp) ? alone : 'waiting';
    } else {
      channelChange.suspectDeliveryId = delivery.id;
      outcome = alone;
    }
  }
  if (outcome === 'failed' && maybeSent && !reason!.startsWith('Not confirmed')) {
    reason = `Not confirmed as sent. ${reason}`;
  }
  // Stopped by a person while it was being sent: it stays stopped, unless it did go.
  const stopped = current?.status === 'failed' && outcome !== 'sent';
  if (stopped) delete channelChange.suspectDeliveryId;

  await s.tx.insert(notificationDeliveryAttempts).values({
    orgId,
    deliveryId: delivery.id,
    attempt,
    outcome: error === null ? 'sent' : 'error',
    error,
    providerMessageId,
    attemptedAt: at,
  });
  if (!stopped) {
    await s.tx
      .update(notificationDeliveries)
      .set({
        // A held delivery starts its tries again when the channel comes back.
        attempts: outcome === 'waiting' ? 0 : attempt,
        status:
          outcome === 'sent' || outcome === 'failed'
            ? outcome
            : outcome === 'waiting'
              ? 'queued'
              : 'dispatched',
        lastError: reason,
        providerMessageId,
        sentAt: outcome === 'sent' ? at : null,
        updatedAt: at,
      })
      .where(
        and(eq(notificationDeliveries.orgId, orgId), eq(notificationDeliveries.id, delivery.id)),
      );
  }
  await s.tx
    .update(notificationDeliveryExtras)
    .set({ sendingSince: null, unconfirmed, maybeSent, heldAt })
    .where(eq(notificationDeliveryExtras.deliveryId, delivery.id));

  if (pause) {
    // Paused already only while that pause is in force: one that has run out is history.
    const inForce =
      state!.pausedAt !== null && (state!.resumeAfter === null || state!.resumeAfter > at);
    Object.assign(channelChange, {
      pausedAt: inForce ? state!.pausedAt : at,
      reason: reason!,
      // One that waits for a test is not turned into one that ends by itself.
      resumeAfter: inForce && state!.resumeAfter === null ? null : pause.resumeAfter,
      suspectDeliveryId: null,
    });
    if (witness) await holdWitness(s, witness, at);
    if (!inForce) await tellAdministrators(s, channelPausedNotice, channel);
    console.warn(`[delivery] ${channel} paused: ${reason}`);
  }
  if (Object.keys(channelChange).length) {
    await s.tx.update(notificationChannelStates).set(channelChange).where(ofChannel);
  }
  return stopped ? 'failed' : outcome;
}

/**
 * The first of the two that showed the fault. It was the setup, not the message, so it waits with
 * the rest, unless something may already have left.
 */
async function holdWitness(s: ScopedSession, id: string, at: Date): Promise<void> {
  const [row] = await s.tx
    .select()
    .from(notificationDeliveries)
    .where(eq(notificationDeliveries.id, id))
    .for('update');
  if (!row) return;
  await s.tx
    .update(notificationDeliveryExtras)
    .set({ heldAt: at })
    .where(eq(notificationDeliveryExtras.deliveryId, id));
  // Never one that may have left, and never one a person stopped.
  if (row.status !== 'failed' || row.lastError?.startsWith('Not confirmed')) return;
  if (row.lastError === STOPPED_REASON) return;
  if (!insideWaitWindow(row.createdAt, at)) return;
  await s.tx
    .update(notificationDeliveries)
    .set({ status: 'queued', attempts: 0, dispatchedAt: null, updatedAt: at })
    .where(eq(notificationDeliveries.id, id));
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
  const [extras] = await db
    .select()
    .from(notificationDeliveryExtras)
    .where(eq(notificationDeliveryExtras.deliveryId, delivery.id));

  const sender = senderFor(channel, options.production ?? getEnv().NODE_ENV === 'production');
  const [pause] = test
    ? []
    : await db
        .select()
        .from(notificationChannelStates)
        .where(
          and(
            eq(notificationChannelStates.orgId, delivery.orgId),
            eq(notificationChannelStates.channel, channel),
            pauseInForce(now()),
          ),
        );
  if (!insideWaitWindow(delivery.createdAt, now())) {
    const gone = extras && (extras.unconfirmed > 0 || extras.maybeSent || extras.sendingSince);
    const reason = gone
      ? TOO_OLD_UNCONFIRMED_REASON
      : !sender
        ? notSetUpReason(channel)
        : pause
          ? pausedReason(channel, pause.reason ?? '')
          : TOO_OLD_REASON;
    await set({ status: 'failed', lastError: reason, updatedAt: now() });
    return 'failed';
  }
  if (!sender || pause) {
    await set({ status: 'queued', dispatchedAt: null, updatedAt: now() });
    return 'waiting';
  }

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
    if (!row || row.status === 'sent' || row.status === 'failed') return 'done' as const;
    const [mark] = await s.tx
      .select()
      .from(notificationDeliveryExtras)
      .where(eq(notificationDeliveryExtras.deliveryId, delivery.id));
    const since = mark?.sendingSince;
    // Another job is at it, or one has just crashed: this one must come back, not finish.
    if (since && now().getTime() - since.getTime() < SENDING_MS) return 'busy' as const;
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
  if (claim === 'done') return 'skipped';
  if (claim === 'busy') return 'retry';
  if (claim === 'lost') return 'failed';

  let providerMessageId: string | null = null;
  let error: string | null = null;
  let failure: DeliveryError | null = null;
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
    failure = caught instanceof DeliveryError ? caught : null;
  }
  const attempt = {
    error,
    failure,
    unconfirmed: claim.unconfirmed + (failure?.kind === 'timeout' ? 1 : 0),
  };
  return withScope(db, systemActor(delivery.orgId), (s) =>
    settle(s, delivery, extras, attempt, providerMessageId, now()),
  );
}
