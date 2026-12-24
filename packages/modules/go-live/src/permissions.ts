import { AccessDeniedError, definePermissions, grantsFor, type ScopedSession } from '@solarhr/core';

/**
 * Data migration (WP-64). Uploading needs the spec's own import permission too (people, leave or
 * pay), and committing needs a second person's approval. The checklist's pay totals need the pay
 * read permission on top of the checklist's own.
 */
export const goLivePermissions = definePermissions({
  'go_live.batch.upload': 'Upload a data migration file, see its dry run and send it for approval',
  'go_live.checklist.read':
    'See the go-live checklist and the totals to compare with the earlier records',
});
export type GoLivePermission = keyof typeof goLivePermissions;

export const ROLE_GRANTS: Record<string, GoLivePermission[]> = {
  admin: Object.keys(goLivePermissions) as GoLivePermission[],
  hr_admin: Object.keys(goLivePermissions) as GoLivePermission[],
  // The second person on a pay file: sees the pay (reveal permission) and decides on it, but never uploads.
  payroll: ['go_live.checklist.read'],
};

/** Migration works on the whole organisation: a grant limited to a team or department does not count. */
export function requireOrgWide(s: Pick<ScopedSession, 'actor'>, permission: string): void {
  if (!grantsFor(s.actor, permission).some((grant) => grant.scopeType === 'all')) {
    throw new AccessDeniedError();
  }
}
