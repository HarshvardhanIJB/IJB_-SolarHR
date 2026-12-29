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
  /*
   * Turns away a second start and says so; a failure of the whole run is logged here (a rule's own
   * failure is logged with its ids where it happens) and the next tick runs again.
   */
  const alone = (queue: string, work: () => Promise<unknown>) => {
    let running = false;
    return async () => {
      if (running) {
        console.warn(`[worker] ${queue} skipped: the last run has not finished`);
        return { skipped: true };
      }
      running = true;
      try {
        return await work();
      } catch (error) {
        const name = error instanceof Error ? error.name : typeof error;
        console.error(`[worker] ${queue} failed name=${name}`);
        return { failed: true };
      } finally {
        running = false;
      }
    };
  };

  await boss.createQueue(AUTOMATION_SWEEP_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(
    AUTOMATION_SWEEP_QUEUE,
    alone(AUTOMATION_SWEEP_QUEUE, async () => {
      const result = await runAutomationSweep(deps.db, { now: deps.now() });
      if (result.runs || result.held || result.errors) {
        console.info(
          `[worker] automation runs=${result.runs} held=${result.held} errors=${result.errors}`,
        );
      }
      return result;
    }),
  );

  await boss.createQueue(AUTOMATION_WEBHOOK_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(
    AUTOMATION_WEBHOOK_QUEUE,
    alone(AUTOMATION_WEBHOOK_QUEUE, async () => {
      const result = await runWebhookDeliveries(deps.db, {
        clock: deps.now,
        demo: getEnv().DEMO_MODE,
      });
      if (result.delivered || result.retried || result.failed) {
        console.info(
          `[worker] webhooks delivered=${result.delivered} retried=${result.retried} failed=${result.failed}`,
        );
      }
      return result;
    }),
  );

  if (deps.schedules) {
    await boss.schedule(AUTOMATION_SWEEP_QUEUE, deps.schedules.automationSweep ?? '*/5 * * * *');
    await boss.schedule(AUTOMATION_WEBHOOK_QUEUE, deps.schedules.automationWebhooks ?? '* * * * *');
  }
}
