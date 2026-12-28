import { createHash } from 'node:crypto';
import { getFieldCipher, getSubjectResolver, ScopedSession, type Grant } from '@solarhr/core';
import type { ReportDefinition } from './registry';

/*
 * How this module reads and writes its own report files. Internal: nothing here is exported from the
 * package, since `delegated` adds rights a caller does not hold.
 */

/**
 * What the person may see, as one value: their grants, for a grant limited to their team who is in
 * it, and whatever else the report names (delegations). A file made under one value is not handed
 * out under another.
 */
export async function rightsOf(
  s: ScopedSession,
  definition: Pick<ReportDefinition, 'rights'>,
): Promise<string> {
  const grants = s.actor.grants.map((g) =>
    [g.permission, g.scopeType, g.scopeRef ?? '', [...g.departmentIds].sort().join(',')].join('|'),
  );
  const team = s.actor.grants.some((g) => g.scopeType === 'team')
    ? await getSubjectResolver().team({ db: s.tx, actor: s.actor })
    : [];
  const other = (await definition.rights?.(s)) ?? '';
  return createHash('sha256')
    .update(JSON.stringify([[...new Set(grants)].sort(), [...team].sort(), other]))
    .digest('hex');
}

/** Extra rights for this module's own file, never for a caller's read. */
export function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  const grant = (permission: string): Grant => ({
    permission,
    scopeType: 'all',
    scopeRef: null,
    departmentIds: [],
    roleKey: 'reports',
  });
  return new ScopedSession(
    s.tx,
    { ...s.actor, grants: [...s.actor.grants, ...permissions.map(grant)] },
    getFieldCipher(),
  );
}
