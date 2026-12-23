import type { ReferenceContext } from '../reference/index';
import { workflowOnce } from '../reference/items';
import { ACCESS_APPROVAL_STEP, ACCESS_CHANGE_ENTITY } from '../auth/admin/changes';

/*
 * Access administration reference data: the approval workflow of a change to someone's access. One
 * fixed step whose approver is resolved in code (someone who holds `core.role.manage` org-wide, or
 * the director role, other than the proposer and the person concerned); the step's decision handler
 * checks that again, whatever a later version of this workflow says. No permissions are added: the
 * starter roles already hold `core.user.*` and `core.role.*` where they should.
 */
export async function accessReference(ctx: ReferenceContext): Promise<void> {
  await workflowOnce(ctx, 'core', `workflow:${ACCESS_CHANGE_ENTITY}:v1`, {
    entityType: ACCESS_CHANGE_ENTITY,
    name: 'Access change: a second user approves',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'director',
    steps: [ACCESS_APPROVAL_STEP],
  });
}
