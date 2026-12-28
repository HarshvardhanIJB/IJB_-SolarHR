import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import { runVaultSweep } from '@solarhr/module-vault';

/** Makes the approved export bundles and removes the expired ones (the vault). */
export const VAULT_EXPORTS_QUEUE = 'vault.exports';

/**
 * Registers the queue. A request is claimed by a conditional update, so a repeat or a second
 * worker is harmless; the payload carries nothing and logs carry counts only.
 */
export async function registerVaultJobs(
  boss: PgBoss,
  deps: { db: Database; now: () => Date; schedules: { vaultExports?: string } | null },
): Promise<void> {
  await boss.createQueue(VAULT_EXPORTS_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(VAULT_EXPORTS_QUEUE, async () => {
    const result = await runVaultSweep(deps.db, { now: deps.now() });
    if (result.made || result.failed || result.expired) {
      console.info(
        `[worker] vault exports made=${result.made} failed=${result.failed} expired=${result.expired}`,
      );
    }
    return result;
  });
  if (deps.schedules) {
    await boss.schedule(VAULT_EXPORTS_QUEUE, deps.schedules.vaultExports ?? '* * * * *');
  }
}
