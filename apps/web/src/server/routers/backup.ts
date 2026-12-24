import {
  backupConfigFrom,
  backupPermissions as p,
  backupStatus,
  retentionInput,
  saveRetention,
  requireOrgWide,
} from '@solarhr/module-backup';
import { permissionProcedure, router } from '../trpc';

/*
 * Backup and restore test (WP-64). The screen shows facts about backups: ages, sizes, results and
 * what is not set up. It never shows a key, an address or the contents of a backup. Both procedures
 * need an organisation-wide grant: a backup holds every record of the company.
 */
export const backupRouter = router({
  status: permissionProcedure(p['backup.status.read']).query(({ ctx }) =>
    ctx.scope((s) => backupStatus(s, backupConfigFrom(), new Date())),
  ),
  saveRetention: permissionProcedure(p['backup.settings.manage'])
    .input(retentionInput)
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        requireOrgWide(s, 'backup.settings.manage');
        return saveRetention(s, input);
      }),
    ),
});
