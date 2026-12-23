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

/** A restore test that has not passed for this long, while backups exist, is a problem in itself. */
const RESTORE_STALE_MS = 48 * 3_600_000;

export interface WatchOutcome {
  problem: 'stale' | 'restore_failed' | 'restore_stale' | 'documents' | 'second_copy' | null;
  notified: number;
}

/**
 * Tells administrators when the newest good backup is older than 26 hours (or there is none) or the
 * newest restore test failed. Each problem is said once (the key is kept in the settings row; it also covers a restore test that has not passed for two days, uploaded documents that could not be checked or copied, and a newest backup that did not reach the second bucket), and a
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

    // Everything that is wrong now, each with the key that says "already told": a problem is said once, and again when it changes.
    const [passedTest] = await s.tx
      .select({ at: backupRuns.startedAt })
      .from(backupRuns)
      .where(
        and(
          eq(backupRuns.orgId, ctx.orgId),
          eq(backupRuns.kind, 'restore_test'),
          eq(backupRuns.status, 'ok'),
        ),
      )
      .orderBy(desc(backupRuns.startedAt))
      .limit(1);
    const [firstGood] = await s.tx
      .select({ at: backupRuns.startedAt })
      .from(backupRuns)
      .where(
        and(
          eq(backupRuns.orgId, ctx.orgId),
          eq(backupRuns.kind, 'backup'),
          eq(backupRuns.status, 'ok'),
        ),
      )
      .orderBy(backupRuns.startedAt)
      .limit(1);
    const problems: { code: NonNullable<WatchOutcome['problem']>; key: string; text: string }[] =
      [];
    if (stale) problems.push({ code: 'stale', key: `stale:${today}`, text: '' });
    if (test && test.status === 'failed') {
      problems.push({ code: 'restore_failed', key: `restore:${test.id}`, text: test.error ?? '' });
    }
    const testedSince = passedTest?.at ?? firstGood?.at ?? null;
    if (good && testedSince && now.getTime() - testedSince.getTime() > RESTORE_STALE_MS) {
      problems.push({
        code: 'restore_stale',
        key: `restorestale:${today}`,
        text: 'No restore test has passed for more than two days, so the newest backup has not been shown to restore.',
      });
    }
    const goodManifest = good?.manifest as { documents?: { missing?: number } } | null | undefined;
    if (good && (goodManifest?.documents?.missing ?? 0) > 0) {
      problems.push({
        code: 'documents',
        key: `docs:${good.id}`,
        text: `${goodManifest!.documents!.missing} uploaded document object(s) were missing, did not match their checksum or could not be copied at the newest backup.`,
      });
    }
    if (good && ctx.second && !good.secondCopy) {
      problems.push({
        code: 'second_copy',
        key: `second:${good.id}`,
        text: 'The newest backup was not copied to the second bucket.',
      });
    }
    const key = problems.length > 0 ? problems.map((p) => p.key).join('|') : null;
    const problem = problems[0]?.code ?? null;
    if (key === (settings?.lastAlertKey ?? null)) return { problem, notified: 0 };

    let notified = 0;
    if (key) {
      const recipients = await holders(s, 'backup.status.read', today);
      if (recipients.length > 0) {
        const link = { path: '/staff/settings/backup' };
        for (const item of problems) {
          const result =
            item.code === 'stale'
              ? await notify(s, {
                  event: backupEvents.stale,
                  recipients,
                  vars: { hours: ageHours === null ? 'more than 26' : Math.floor(ageHours) },
                  link,
                })
              : item.code === 'restore_failed'
                ? await notify(s, {
                    event: backupEvents.restoreFailed,
                    recipients,
                    vars: { reason: (item.text || 'see the backup screen').slice(0, 200) },
                    link,
                  })
                : await notify(s, {
                    event: backupEvents.attention,
                    recipients,
                    vars: { problem: item.text.slice(0, 300) },
                    link,
                  });
          notified += result.inApp;
        }
      }
    }
    await s.tx
      .insert(backupSettings)
      .values({ orgId: ctx.orgId, lastAlertKey: key })
      .onConflictDoUpdate({ target: backupSettings.orgId, set: { lastAlertKey: key } });
    return { problem, notified };
  });
}
