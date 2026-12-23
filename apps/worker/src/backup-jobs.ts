import type { PgBoss } from 'pg-boss';
import { eq } from '@solarhr/db/orm';
import { orgs, type Database } from '@solarhr/db';
import { findOrgIdBySlug, getEnv, getFieldCipher } from '@solarhr/core';
import { getStreamingObjectStore } from '@solarhr/core/storage';
import {
  BACKUP_TICK_QUEUE,
  backupConfigFrom,
  keyFrom,
  runBackupTick,
  secondIdOf,
  secondStoreFrom,
  toolsFrom,
  type BackupContext,
} from '@solarhr/module-backup';

/*
 * The nightly backup, its restore test and the watch that tells administrators about a stale backup or
 * a failed test (WP-64) are one job that looks at the clock: every quarter of an hour while the worker
 * is awake, and once when it starts, it runs what the stored times say is due, in the organisation's own
 * time zone. A worker that a host put to sleep overnight therefore catches up when it wakes. Logs carry
 * counts and codes, never a name, key or address. In demo mode backups are off: nothing is scheduled.
 */

async function contextFor(db: Database, now: () => Date): Promise<BackupContext | null> {
  const env = getEnv();
  const config = backupConfigFrom(env);
  if (config.demo) {
    console.info('[worker] backup: off in demo mode');
    return null;
  }
  if (!config.hasKey) {
    console.warn(
      '[worker] backup: NOT CONFIGURED (BACKUP_ENCRYPTION_KEY is not set); nothing was backed up',
    );
    return null;
  }
  const orgId = await findOrgIdBySlug(db, env.AUTH_ORG_SLUG);
  const [org] = await db.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return {
    db,
    orgId,
    timezone: org?.timezone ?? 'Asia/Kolkata',
    databaseUrl: env.DATABASE_URL,
    now,
    primary: getStreamingObjectStore(),
    second: secondStoreFrom(config),
    secondId: secondIdOf(config),
    keys: keyFrom(config),
    tools: toolsFrom(config),
  };
}

export async function registerBackupJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    schedules: { backupTick?: string } | null;
  },
): Promise<void> {
  // pg-boss fails a job that stays active longer than the queue's `expireInSeconds` (15 minutes unless
  // set; https://timgit.github.io/pg-boss/api/queues). A dump of a large database takes longer, so the
  // queue allows six hours; the advisory lock in the tick stops two looks overlapping anyway.
  await boss.createQueue(BACKUP_TICK_QUEUE, {
    policy: 'stately',
    retryLimit: 0,
    expireInSeconds: 6 * 3600,
  });
  await boss.work(BACKUP_TICK_QUEUE, async () => {
    const ctx = await contextFor(deps.db, deps.now);
    if (!ctx) return { skipped: true };
    const outcome = await runBackupTick({ ...ctx, cipher: getFieldCipher() });
    console.info(
      `[worker] backup tick skipped=${outcome.skipped} backup=${outcome.backup?.status ?? 'not due'} restoreTest=${outcome.restoreTest?.status ?? 'not due'} watch=${outcome.watch.problem ?? 'none'} notified=${outcome.watch.notified}`,
    );
    return {
      backup: outcome.backup?.status ?? null,
      restoreTest: outcome.restoreTest?.status ?? null,
    };
  });
  if (deps.schedules && !backupConfigFrom().demo) {
    await boss.schedule(BACKUP_TICK_QUEUE, deps.schedules.backupTick ?? '*/15 * * * *');
    // A worker that has just woken looks at once, not at the next quarter hour.
    await boss.send(BACKUP_TICK_QUEUE, {}, { singletonKey: 'start' }).catch(() => undefined);
  }
}
