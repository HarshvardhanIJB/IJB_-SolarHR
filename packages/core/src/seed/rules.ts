import type { ReferenceContext } from '../reference/index';
import { grantOnce, workflowOnce } from '../reference/items';

/*
 * WP-06 seed additions: the rules studio's permissions on the starter roles and the approval
 * workflow for rule changes. The statutory packs themselves are loaded by the rules module's own
 * seed (`pnpm db:seed` runs both), because core does not depend on the rules engine.
 * Reference data, applied once per organisation.
 */

const rolePermissionAdditions: Record<string, string[]> = {
  admin: ['rules.*'],
  hr_admin: ['rules.pack.read', 'rules.version.manage', 'rules.value.verify'],
  payroll: ['rules.pack.read', 'rules.version.manage'],
  hr_executive: ['rules.pack.read'],
  director: ['rules.pack.read'],
};

const WORKFLOW_SEED_NAME = 'workflow:rules.version:v1';

/** The rules studio's grants on the starter roles and the rule-change workflow. */
export async function rulesAccessReference(ctx: ReferenceContext): Promise<void> {
  await grantOnce(ctx, 'core', rolePermissionAdditions, '');
  await workflowOnce(ctx, 'core', WORKFLOW_SEED_NAME, {
    entityType: 'rules.version',
    name: 'Rule change approval (demo)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'admin',
    steps: [
      { name: 'Compliance review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 },
    ],
  });
}
