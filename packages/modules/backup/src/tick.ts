import { and, desc, eq } from '@solarhr/db/orm';
import { backupRuns } from '@solarhr/db';
import { systemActor, withScope, type FieldCipher } from '@solarhr/core';
import { runBackup, type BackupOutcome } from './backup-run';
import type { BackupContext } from './context';
import { runRestoreTest, type RestoreOutcome } from './restore-test';
import { backupIsDue, restoreTestIsDue, type TickFacts } from './schedule';
import { readRetention } from './settings';
import { connectionOf } from './dump';
import { recoverInterrupted } from './recover';
import { runBackupWatch, type WatchOutcome } from './watch';

export interface TickOutcome {
  /** True when another worker (or an earlier look that is still running) holds the lock: nothing was done. */
  skipped: boolean;
  backup: BackupOutcome | null;
  restoreTest: RestoreOutcome | null;
  watch: WatchOutcome;
}

async function factsOf(ctx: BackupContext): Promise<TickFacts> {
  return withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
    const settings = await readRetention(s);
    const latest = async (kind: 'backup' | 'restore_test', onlyGood: boolean) => {
      const [row] = await s.tx
        .select({ at: backupRuns.startedAt })
        .from(backupRuns)
        .where(
          and(
            eq(backupRuns.orgId, ctx.orgId),
            eq(backupRuns.kind, kind),
            ...(onlyGood ? [eq(backupRuns.status, 'ok' as const)] : []),
          ),
        )
        .orderBy(desc(backupRuns.startedAt))
        .limit(1);
      return row?.at ?? null;
    };
    return {
      now: ctx.now(),
      timezone: ctx.timezone,
      backupAt: settings.backupAt,
      restoreTestAt: settings.restoreTestAt,
      lastBackupStartedAt: await latest('backup', false),
      lastGoodBackupAt: await latest('backup', true),
      lastRestoreStartedAt: await latest('restore_test', false),
    };
  });
}

/**
 * One look at the clock. The worker calls this every quarter of an hour while it is awake, and once when
 * it starts: what is due by the stored times (the nightly backup at its time in the organisation's own
 * zone, the restore test after it, either at once when it is more than a day old) is run, in that order,
 * and then the watch says what is wrong. A worker that slept through the night therefore catches up
 * the moment it wakes, and the screen's "overdue" comes from the same stored times.
 */
export async function runBackupTick(
  ctx: BackupContext & { cipher: FieldCipher },
): Promise<TickOutcome> {
  // One look at a time across every worker (a rolling deploy runs two for a while): a session lock on a
  // connection of its own, held for the whole look and given back whatever happens.
  const lock = await connectionOf(ctx.db);
  lock.on('error', () => undefined);
  try {
    const got = (
      await lock.query("select pg_try_advisory_lock(hashtext('solarhr:backup:tick')) as got")
    ).rows[0]?.['got'];
    if (got !== true) {
      return {
        skipped: true,
        backup: null,
        restoreTest: null,
        watch: { problem: null, notified: 0 },
      };
    }
    try {
      await recoverInterrupted(ctx);
      let backup: BackupOutcome | null = null;
      let restoreTest: RestoreOutcome | null = null;
      if (backupIsDue(await factsOf(ctx))) backup = await runBackup(ctx);
      if (restoreTestIsDue(await factsOf(ctx))) restoreTest = await runRestoreTest(ctx);
      const watch = await runBackupWatch(ctx);
      return { skipped: false, backup, restoreTest, watch };
    } finally {
      await lock
        .query("select pg_advisory_unlock(hashtext('solarhr:backup:tick'))")
        .catch(() => undefined);
    }
  } finally {
    lock.release();
  }
}
