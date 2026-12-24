import { eq } from '@solarhr/db/orm';
import { backupSettings } from '@solarhr/db';
import { writeAudit, ValidationError, type ScopedSession } from '@solarhr/core';
import { z } from 'zod';
import { requireOrgWide } from './permissions';
import { DEFAULT_RETENTION } from './constants';
import type { RetentionPolicy } from './retention';

const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** How many backups are kept, and when the nightly backup and its restore test are due (organisation time). */
export const retentionInput = z.object({
  keepDaily: z.number().int().min(1).max(60),
  keepWeekly: z.number().int().min(0).max(52),
  keepMonthly: z.number().int().min(0).max(60),
  backupAt: clockTime.default('02:00'),
  restoreTestAt: clockTime.default('03:00'),
});

type Tx = Pick<ScopedSession, 'tx' | 'actor'>;

/** The retention setting of the organisation; the starting values until someone changes them. */
export interface BackupSettings extends RetentionPolicy {
  backupAt: string;
  restoreTestAt: string;
  lastAlertKey: string | null;
}

export async function readRetention(s: Tx): Promise<BackupSettings> {
  const [row] = await s.tx
    .select()
    .from(backupSettings)
    .where(eq(backupSettings.orgId, s.actor.orgId));
  return row
    ? {
        keepDaily: row.keepDaily,
        keepWeekly: row.keepWeekly,
        keepMonthly: row.keepMonthly,
        backupAt: row.backupAt,
        restoreTestAt: row.restoreTestAt,
        lastAlertKey: row.lastAlertKey,
      }
    : { ...DEFAULT_RETENTION, backupAt: '02:00', restoreTestAt: '03:00', lastAlertKey: null };
}

/** Changes how many daily, weekly and monthly backups are kept. Audited; takes effect at the next prune. */
export async function saveRetention(s: ScopedSession, input: z.input<typeof retentionInput>) {
  requireOrgWide(s, 'backup.settings.manage');
  const parsed = retentionInput.safeParse(input);
  if (!parsed.success) throw new ValidationError('errors.backup.retention.invalid');
  const before = await readRetention(s);
  await s.tx
    .insert(backupSettings)
    .values({ orgId: s.actor.orgId, ...parsed.data, updatedBy: s.actor.userId })
    .onConflictDoUpdate({
      target: backupSettings.orgId,
      set: { ...parsed.data, updatedBy: s.actor.userId, updatedAt: new Date() },
    });
  await writeAudit(s.tx, s.actor, {
    action: 'update',
    entityType: 'backup.settings',
    entityId: s.actor.orgId,
    before: {
      keepDaily: before.keepDaily,
      keepWeekly: before.keepWeekly,
      keepMonthly: before.keepMonthly,
      backupAt: before.backupAt,
      restoreTestAt: before.restoreTestAt,
    },
    after: parsed.data,
  });
  return parsed.data;
}
