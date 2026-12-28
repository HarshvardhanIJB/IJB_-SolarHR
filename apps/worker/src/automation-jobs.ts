import type { PgBoss } from 'pg-boss';
import { getEnv } from '@solarhr/core';
import type { Database } from '@solarhr/db';
import { runAutomationSweep, runWebhookDeliveries } from '@solarhr/module-automation';

/** Looks for what has happened and runs the rules it sets off (CORE-13). */
export const AUTOMATION_SWEEP_QUEUE = 'automation.sweep';
/** Sends queued webhooks and retries those that failed, each when its wait is over. */
export const AUTOMATION_WEBHOOK_QUEUE = 'automation.webhooks';

/**
 * Rules every five minutes, webhooks every minute. Both queues are "stately" (one running, one
 * waiting), and a second start in this process is turned away, so a slow sweep never overlaps itself.
 * Logs carry ids, codes and counts.
 */
export async function registerAutomationJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    schedules: { automationSweep?: string; automationWebhooks?: string } | null;
  },
): Promise<void> {
  let sweeping = false;
  await boss.createQueue(AUTOMATION_SWEEP_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(AUTOMATION_SWEEP_QUEUE, async () => {
    if (sweeping) return { skipped: true };
    sweeping = true;
    try {
      const result = await runAutomationSweep(deps.db, { now: deps.now() });
      if (result.runs || result.held || result.errors) {
        console.info(
          `[worker] automation runs=${result.runs} held=${result.held} errors=${result.errors}`,
        );
      }
      return result;
    } finally {
      sweeping = false;
    }
  });

  let sending = false;
  await boss.createQueue(AUTOMATION_WEBHOOK_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(AUTOMATION_WEBHOOK_QUEUE, async () => {
    if (sending) return { skipped: true };
    sending = true;
    try {
      const result = await runWebhookDeliveries(deps.db, {
        now: deps.now(),
        demo: getEnv().DEMO_MODE,
      });
      if (result.delivered || result.retried || result.failed) {
        console.info(
          `[worker] webhooks delivered=${result.delivered} retried=${result.retried} failed=${result.failed}`,
        );
      }
      return result;
    } finally {
      sending = false;
    }
  });

  if (deps.schedules) {
    await boss.schedule(AUTOMATION_SWEEP_QUEUE, deps.schedules.automationSweep ?? '*/5 * * * *');
    await boss.schedule(AUTOMATION_WEBHOOK_QUEUE, deps.schedules.automationWebhooks ?? '* * * * *');
  }
}
