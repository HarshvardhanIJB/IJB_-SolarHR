import { and, eq } from '@solarhr/db/orm';
import { approvalWorkflows, rolePermissions, type Executor } from '@solarhr/db';
import { insertWorkflowVersion } from '../approvals/workflows';

/*
 * WP-06 seed additions: the rules studio's permissions on the starter roles and the approval
 * workflow for rule changes. The statutory packs themselves are loaded by the rules module's own
 * seed (`pnpm db:seed` runs both), because core does not depend on the rules engine.
 * Idempotent like the rest of the seed.
 */

type SeedId = (name: string) => string;

const rolePermissionAdditions: Record<string, string[]> = {
  admin: ['rules.*'],
  hr_admin: ['rules.pack.read', 'rules.version.manage', 'rules.value.verify'],
  payroll: ['rules.pack.read', 'rules.version.manage'],
  hr_executive: ['rules.pack.read'],
  director: ['rules.pack.read'],
};

const WORKFLOW_SEED_NAME = 'workflow:rules.version:v1';

export async function seedRulesAccess(tx: Executor, orgId: string, seedId: SeedId): Promise<void> {
  for (const [roleKey, permissionList] of Object.entries(rolePermissionAdditions)) {
    for (const permission of permissionList) {
      await tx
        .insert(rolePermissions)
        .values({
          id: seedId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: seedId(`role:${roleKey}`),
          permission,
        })
        .onConflictDoNothing();
    }
  }
  const id = seedId(WORKFLOW_SEED_NAME);
  const [existing] = await tx
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, id)));
  if (existing) return;
  await insertWorkflowVersion(
    tx,
    orgId,
    {
      entityType: 'rules.version',
      name: 'Rule change approval (demo)',
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: 'admin',
      steps: [
        { name: 'Compliance review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 },
      ],
    },
    { id },
  );
}
