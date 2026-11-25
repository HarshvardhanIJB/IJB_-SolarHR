import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import type { PdfRenderer } from '@solarhr/core/templates';
import { VOUCHER_QUEUE, runVoucherSweep } from '@solarhr/module-expenses';

/** Makes the claim vouchers asked for (WP-40). The payload carries nothing: queued vouchers are read from the database. */
export const EXPENSES_VOUCHER_QUEUE = VOUCHER_QUEUE;

/**
 * Registers the voucher queue. A voucher is claimed by its `queued` state, so a repeat or a second
 * worker is harmless. Logs carry counts only. Without a renderer the vouchers wait.
 */
export async function registerExpensesJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    renderer?: PdfRenderer | undefined;
    schedules: { expenseVouchers?: string } | null;
  },
): Promise<void> {
  if (!deps.renderer) return;
  const renderer = deps.renderer;
  await boss.createQueue(EXPENSES_VOUCHER_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(EXPENSES_VOUCHER_QUEUE, async () => {
    const result = await runVoucherSweep(deps.db, { renderer });
    if (result.rendered || result.failed) {
      console.info(`[worker] expense vouchers rendered=${result.rendered} failed=${result.failed}`);
    }
    return result;
  });
  if (deps.schedules) {
    await boss.schedule(EXPENSES_VOUCHER_QUEUE, deps.schedules.expenseVouchers ?? '* * * * *');
  }
}
