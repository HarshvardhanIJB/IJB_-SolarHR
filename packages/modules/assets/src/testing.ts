import type { Actor, Grant } from '@solarhr/core';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { demoAssetId, seedAssets } from './seed';

export { demoAssetId };

/** Adds the assets module's permissions, pack, types, kits and stock to a seeded test database. */
export const seedAssetsForTest = (t: Pick<SeededTestDatabase, 'client' | 'orgId'>) =>
  seedAssets(t.client.db, t.orgId);

/** The same user, holding only these permissions, for one department. */
export const departmentOnly = (
  actor: Actor,
  departmentId: string,
  permissions: readonly string[],
): Actor => ({
  ...actor,
  grants: permissions.map(
    (permission): Grant => ({
      permission,
      scopeType: 'department',
      scopeRef: departmentId,
      departmentIds: [departmentId],
      roleKey: 'test',
    }),
  ),
});
