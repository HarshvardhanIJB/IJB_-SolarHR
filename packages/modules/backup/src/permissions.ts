import { AccessDeniedError, definePermissions, grantsFor, type ScopedSession } from '@solarhr/core';

/**
 * Backup and restore test (WP-64). Only the administrator holds these: a backup holds every record of
 * the company, so the screen shows facts about backups (sizes, ages, results) and never their contents.
 */
export const backupPermissions = definePermissions({
  'backup.status.read':
    'See the backup screen: last backup, last restore test and what is not set up',
  'backup.settings.manage': 'Change how many daily, weekly and monthly backups are kept',
});
export type BackupPermission = keyof typeof backupPermissions;

export const ROLE_GRANTS: Record<string, BackupPermission[]> = {
  admin: Object.keys(backupPermissions) as BackupPermission[],
};

/** Backups are organisation-wide: a grant limited to a team or department does not count. */
export function requireOrgWide(
  s: Pick<ScopedSession, 'actor'>,
  permission: BackupPermission,
): void {
  const ok = grantsFor(s.actor, permission).some((grant) => grant.scopeType === 'all');
  if (!ok) throw new AccessDeniedError();
}
