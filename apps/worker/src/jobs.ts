import type { PgBoss } from 'pg-boss';

export const HEALTH_QUEUE = 'health';

export function handleHealthJob(): { ok: true } {
  return { ok: true };
}

/** Registers every job handler. WP-00 has only the health job. */
export async function registerJobs(boss: PgBoss): Promise<void> {
  await boss.createQueue(HEALTH_QUEUE);
  await boss.work(HEALTH_QUEUE, async () => {
    handleHealthJob();
  });
}
