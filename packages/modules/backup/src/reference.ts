import { defineReferenceData, grantOnce, type ReferenceContext } from '@solarhr/core';
import { backupSettings } from '@solarhr/db';
import { ROLE_GRANTS } from './permissions';

/*
 * The backup module's reference data, applied once per organisation: the administrator's permissions
 * and the starting settings row (7 daily, 4 weekly and 12 monthly backups, the nightly backup at 02:00
 * and its restore test at 03:00 in the organisation's own time zone). Nothing invented: no demo data
 * exists here, because backups are off in demo mode.
 */

/** The key of the starting settings item. */
export const SETTINGS_ITEM_KEY = 'backup:settings:starting';

/** Returns how many role permissions were added. */
export async function applyBackupReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'backup', ROLE_GRANTS);
  await ctx.once(SETTINGS_ITEM_KEY, async () => {
    const inserted = await ctx.db
      .insert(backupSettings)
      .values({ id: ctx.id('backup:settings'), orgId: ctx.orgId })
      .onConflictDoNothing()
      .returning({ id: backupSettings.id });
    return inserted.length > 0;
  });
  return permissions;
}

export const reference = defineReferenceData({
  module: 'backup',
  apply: async (ctx) => {
    await applyBackupReference(ctx);
  },
});
