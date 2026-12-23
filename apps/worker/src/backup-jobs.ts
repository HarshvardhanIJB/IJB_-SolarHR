import type { PgBoss } from 'pg-boss';
import { eq } from '@solarhr/db/orm';
import { orgs, type Database } from '@solarhr/db';
import { findOrgIdBySlug, getEnv, getFieldCipher } from '@solarhr/core';
import { getObjectStore } from '@solarhr/core/storage';
import {
  BACKUP_QUEUE,
  BACKUP_WATCH_QUEUE,
  RESTORE_TEST_QUEUE,
  backupConfigFrom,
  keyFrom,
  runBackup,
  runBackupWatch,
  runRestoreTest,
  secondStoreFrom,
  toolsFrom,
  type BackupContext,
} from '@solarhr/module-backup';

/*
 * Nightly backup, the restore test of the newest backup, and the watch that tells administrators
 * about a stale backup or a failed test (WP-64). Logs carry counts and codes, never a name, key or
 * address. In demo mode backups are off: nothing is scheduled and a run does nothing.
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
    primary: getObjectStore(),
    second: secondStoreFrom(config),
    key: keyFrom(config),
    tools: toolsFrom(config),
  };
}

export async function registerBackupJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    schedules: { backupNightly?: string; backupRestoreTest?: string; backupWatch?: string } | null;
  },
): Promise<void> {
  await boss.createQueue(BACKUP_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(BACKUP_QUEUE, async () => {
    const ctx = await contextFor(deps.db, deps.now);
    if (!ctx) return { skipped: true };
    const outcome = await runBackup(ctx);
    console.info(
      `[worker] backup status=${outcome.status} secondCopy=${outcome.secondCopy} pruned=${outcome.pruned}`,
    );
    return outcome;
  });
  await boss.createQueue(RESTORE_TEST_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(RESTORE_TEST_QUEUE, async () => {
    const ctx = await contextFor(deps.db, deps.now);
    if (!ctx) return { skipped: true };
    const outcome = await runRestoreTest({ ...ctx, cipher: getFieldCipher() });
    console.info(
      `[worker] restore test status=${outcome.status} failedChecks=${outcome.checks.filter((c) => c.status === 'failed').length}`,
    );
    return { status: outcome.status };
  });
  await boss.createQueue(BACKUP_WATCH_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(BACKUP_WATCH_QUEUE, async () => {
    const ctx = await contextFor(deps.db, deps.now);
    if (!ctx) return { skipped: true };
    const outcome = await runBackupWatch(ctx);
    console.info(
      `[worker] backup watch problem=${outcome.problem ?? 'none'} notified=${outcome.notified}`,
    );
    return outcome;
  });
  if (deps.schedules && !backupConfigFrom().demo) {
    // 02:00, 03:00 and every six hours, India time (the host runs UTC).
    await boss.schedule(BACKUP_QUEUE, deps.schedules.backupNightly ?? '30 20 * * *');
    await boss.schedule(RESTORE_TEST_QUEUE, deps.schedules.backupRestoreTest ?? '30 21 * * *');
    await boss.schedule(BACKUP_WATCH_QUEUE, deps.schedules.backupWatch ?? '15 */6 * * *');
  }
}
