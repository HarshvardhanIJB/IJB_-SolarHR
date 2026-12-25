import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import type { PdfRenderer } from '@solarhr/core/templates';
import {
  VOUCHER_QUEUE,
  runBillReadSweep,
  runCoordinatePurge,
  runVoucherSweep,
  type BillReader,
} from '@solarhr/module-expenses';

/** Makes the claim vouchers asked for (WP-40). The payload carries nothing: queued vouchers are read from the database. */
export const EXPENSES_VOUCHER_QUEUE = VOUCHER_QUEUE;

/** Reads queued bill photos (row 41). Logs carry counts only, never anything read. */
export const BILL_READ_QUEUE = 'expenses.bill-read';
/** Removes the coordinates of old captures, for a company that set a period. */
export const BILL_PLACES_QUEUE = 'expenses.bill-places-purge';

let readTimer: ReturnType<typeof setInterval> | undefined;

export function stopBillReadTimer(): void {
  if (readTimer) clearInterval(readTimer);
  readTimer = undefined;
}

async function registerBillJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    /** Null without a key (and on a demo site): queued reads are marked skipped. */
    reader: BillReader | null;
    pollMs?: number | undefined;
    schedules: { billRead?: string; billPlaces?: string } | null;
  },
): Promise<void> {
  await boss.createQueue(BILL_READ_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(BILL_READ_QUEUE, async () => {
    const result = await runBillReadSweep(deps.db, { reader: deps.reader, now: deps.now });
    if (result.done || result.failed || result.timedOut || result.skipped) {
      console.info(
        `[worker] bill reading done=${result.done} failed=${result.failed} timedOut=${result.timedOut} skipped=${result.skipped}`,
      );
    }
    return result;
  });
  await boss.createQueue(BILL_PLACES_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(BILL_PLACES_QUEUE, async () => {
    const result = await runCoordinatePurge(deps.db, { now: deps.now });
    if (result.removed) console.info(`[worker] bill places removed=${result.removed}`);
    return result;
  });
  stopBillReadTimer();
  if (deps.pollMs) {
    // A person is waiting in front of the screen: a minute is too long.
    readTimer = setInterval(() => {
      void boss
        .send(BILL_READ_QUEUE, {}, { singletonKey: 'poll', singletonSeconds: 1 })
        .catch(() => undefined);
    }, deps.pollMs);
    readTimer.unref();
  }
  if (deps.schedules) {
    await boss.schedule(BILL_READ_QUEUE, deps.schedules.billRead ?? '* * * * *');
    await boss.schedule(BILL_PLACES_QUEUE, deps.schedules.billPlaces ?? '30 3 * * *');
  }
}

/**
 * Registers the voucher queue. A voucher is claimed by its `queued` state, so a repeat or a second
 * worker is harmless. Logs carry counts only. Without a renderer the vouchers wait.
 */
export async function registerExpensesJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    renderer?: PdfRenderer | undefined;
    billReader?: BillReader | null | undefined;
    billReadPollMs?: number | undefined;
    schedules: { expenseVouchers?: string; billRead?: string; billPlaces?: string } | null;
  },
): Promise<void> {
  await registerBillJobs(boss, {
    db: deps.db,
    now: deps.now,
    reader: deps.billReader ?? null,
    pollMs: deps.billReadPollMs,
    schedules: deps.schedules,
  });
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
