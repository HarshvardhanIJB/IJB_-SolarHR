import type { PgBoss } from 'pg-boss';
import {
  DELIVERY_MAX_ATTEMPTS,
  deliverNotification,
  dispatchQueuedDeliveries,
  runSlaSweep,
} from '@solarhr/core';
import type { Database } from '@solarhr/db';

export const HEALTH_QUEUE = 'health';
/** Reminds and escalates approval steps past their SLA (CORE-05). */
export const SLA_SWEEP_QUEUE = 'approvals.sla-sweep';
/** Moves queued external notifications into delivery jobs (CORE-07). */
export const OUTBOX_QUEUE = 'notifications.outbox';
/** Sends one email / SMS / WhatsApp delivery; retried by pg-boss. */
export const DELIVER_QUEUE = 'notifications.deliver';

export function handleHealthJob(): { ok: true } {
  return { ok: true };
}

export interface JobDeps {
  db: Database;
  /** Injected clock for tests. */
  now?: () => Date;
  /** Seconds before the first retry of a failed delivery (doubles each time). */
  deliveryRetryDelaySeconds?: number;
  /** Cron schedules; set to null in tests to trigger jobs by hand. */
  schedules?: { slaSweep: string; outbox: string } | null;
}

export class DeliveryRetry extends Error {
  constructor(readonly deliveryId: string) {
    super(`Delivery ${deliveryId} failed; retrying`);
    this.name = 'DeliveryRetry';
  }
}

/** Registers every queue, worker and schedule. Logs carry ids and counts, never message text. */
export async function registerJobs(boss: PgBoss, deps: JobDeps): Promise<void> {
  const now = deps.now ?? (() => new Date());
  const schedules =
    deps.schedules === undefined
      ? { slaSweep: '*/5 * * * *', outbox: '* * * * *' }
      : deps.schedules;

  await boss.createQueue(HEALTH_QUEUE);
  await boss.work(HEALTH_QUEUE, async () => {
    handleHealthJob();
  });

  // One sweep at a time is enough; the sweep itself is idempotent.
  await boss.createQueue(SLA_SWEEP_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(SLA_SWEEP_QUEUE, async () => {
    const result = await runSlaSweep(deps.db, { now: now() });
    if (result.reminded || result.escalated || result.errors) {
      console.info(
        `[worker] sla-sweep reminded=${result.reminded} escalated=${result.escalated} errors=${result.errors}`,
      );
    }
    return result;
  });

  await boss.createQueue(OUTBOX_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.createQueue(DELIVER_QUEUE, {
    retryLimit: DELIVERY_MAX_ATTEMPTS - 1,
    retryDelay: deps.deliveryRetryDelaySeconds ?? 30,
    retryBackoff: true,
  });
  await boss.work(OUTBOX_QUEUE, async () =>
    dispatchQueuedDeliveries(deps.db, {
      enqueue: async ({ id }) => {
        await boss.send(DELIVER_QUEUE, { deliveryId: id }, { singletonKey: id });
      },
    }),
  );
  await boss.work<{ deliveryId: string }>(DELIVER_QUEUE, async ([job]) => {
    if (!job) return;
    const outcome = await deliverNotification(deps.db, job.data.deliveryId, { now });
    // Throwing hands the retry (with backoff) to pg-boss; the attempt is already logged.
    if (outcome === 'retry') throw new DeliveryRetry(job.data.deliveryId);
    if (outcome === 'failed') console.warn(`[worker] delivery ${job.data.deliveryId} failed`);
    return { outcome };
  });

  if (schedules) {
    await boss.schedule(SLA_SWEEP_QUEUE, schedules.slaSweep);
    await boss.schedule(OUTBOX_QUEUE, schedules.outbox);
  }
}
