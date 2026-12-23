import { and, desc, eq, gte, lte, or, isNull, sql } from '@solarhr/db/orm';
import { backupRuns, backupSettings, rolePermissions, roleAssignments, roles } from '@solarhr/db';
import { businessDate, notify, systemActor, withScope, type ScopedSession } from '@solarhr/core';
import { STALE_AFTER_HOURS } from './constants';
import type { BackupContext } from './context';
import { backupEvents } from './events';

/** Users who hold `permission` organisation-wide today (a grant limited to a team does not count). */
async function holders(s: ScopedSession, permission: string, today: string): Promise<string[]> {
  const rows = await s.tx
    .selectDistinct({ userId: roleAssignments.userId })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .where(
      and(
        eq(roleAssignments.orgId, s.actor.orgId),
        eq(roleAssignments.scopeType, 'all'),
        lte(roleAssignments.effectiveFrom, today),
        or(isNull(roleAssignments.effectiveTo), gte(roleAssignments.effectiveTo, today)),
        sql`(${rolePermissions.permission} in (${permission}, '*', 'backup.*') and ${rolePermissions.scopeLimit} is null)`,
      ),
    );
  return rows.map((row) => row.userId);
}

export interface WatchOutcome {
  problem: 'stale' | 'restore_failed' | null;
  notified: number;
}

/**
 * Tells administrators when the newest good backup is older than 26 hours (or there is none) or the
 * newest restore test failed. Each problem is said once (the key is kept in the settings row), and a
 * healthy night clears it, so the next problem is said again.
 */
export async function runBackupWatch(ctx: BackupContext): Promise<WatchOutcome> {
  return withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
    const now = ctx.now();
    const today = businessDate(ctx.timezone, now);
    const [good] = await s.tx
      .select()
      .from(backupRuns)
      .where(
        and(
          eq(backupRuns.orgId, ctx.orgId),
          eq(backupRuns.kind, 'backup'),
          eq(backupRuns.status, 'ok'),
        ),
      )
      .orderBy(desc(backupRuns.startedAt))
      .limit(1);
    const [anyRun] = await s.tx
      .select({ at: backupRuns.startedAt })
      .from(backupRuns)
      .where(eq(backupRuns.orgId, ctx.orgId))
      .orderBy(backupRuns.startedAt)
      .limit(1);
    const [test] = await s.tx
      .select()
      .from(backupRuns)
      .where(
        and(
          eq(backupRuns.orgId, ctx.orgId),
          eq(backupRuns.kind, 'restore_test'),
          sql`${backupRuns.status} <> 'running'`,
        ),
      )
      .orderBy(desc(backupRuns.startedAt))
      .limit(1);
    const [settings] = await s.tx
      .select()
      .from(backupSettings)
      .where(eq(backupSettings.orgId, ctx.orgId));
    const ageHours = good ? (now.getTime() - good.startedAt.getTime()) / 3_600_000 : null;
    // With no backup at all, give a new site its first night before complaining.
    const watchedSince = anyRun?.at ?? settings?.createdAt ?? null;
    const sinceHours = watchedSince ? (now.getTime() - watchedSince.getTime()) / 3_600_000 : 0;
    const stale = good ? ageHours! > STALE_AFTER_HOURS : sinceHours > STALE_AFTER_HOURS;

    let key: string | null = null;
    let problem: WatchOutcome['problem'] = null;
    if (stale) {
      key = `stale:${today}`;
      problem = 'stale';
    } else if (test && test.status === 'failed') {
      key = `restore:${test.id}`;
      problem = 'restore_failed';
    }
    if (key === (settings?.lastAlertKey ?? null)) return { problem, notified: 0 };

    let notified = 0;
    if (key && problem) {
      const recipients = await holders(s, 'backup.status.read', today);
      if (recipients.length > 0) {
        const link = { path: '/staff/settings/backup' };
        const result =
          problem === 'stale'
            ? await notify(s, {
                event: backupEvents.stale,
                recipients,
                vars: { hours: ageHours === null ? 'more than 26' : Math.floor(ageHours) },
                link,
              })
            : await notify(s, {
                event: backupEvents.restoreFailed,
                recipients,
                vars: { reason: (test?.error ?? 'see the backup screen').slice(0, 200) },
                link,
              });
        notified = result.inApp;
      }
    }
    await s.tx
      .insert(backupSettings)
      .values({ orgId: ctx.orgId, lastAlertKey: key })
      .onConflictDoUpdate({ target: backupSettings.orgId, set: { lastAlertKey: key } });
    return { problem, notified };
  });
}
