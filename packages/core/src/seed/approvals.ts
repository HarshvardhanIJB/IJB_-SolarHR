import { and, eq } from '@solarhr/db/orm';
import { approvalWorkflows, rolePermissions, type Executor } from '@solarhr/db';
import { approvalPermissions as a } from '../approvals/registry';
import { insertWorkflowVersion, type WorkflowInput } from '../approvals/workflows';
import { notificationPermissions as n } from '../notifications/service';

/*
 * WP-02 seed additions: approval and notification permissions on the starter roles, and two
 * example workflows for the invented demo org. Thresholds here are demo data, not policy.
 * Idempotent like the rest of the seed.
 */

type SeedId = (name: string) => string;

const rolePermissionAdditions: Record<string, string[]> = {
  admin: ['approvals.*', 'notifications.*'],
  hr_admin: [
    a['approvals.request.read'],
    a['approvals.request.manage'],
    a['approvals.workflow.manage'],
    a['approvals.delegation.manage'],
    n['notifications.template.manage'],
  ],
  hr_executive: [a['approvals.request.read']],
  director: [a['approvals.request.read']],
};

const workflows: { seedName: string; input: WorkflowInput }[] = [
  {
    seedName: 'workflow:recruitment.requisition:v1',
    input: {
      entityType: 'recruitment.requisition',
      name: 'Manpower requisition approval (demo)',
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: 'hr_admin',
      steps: [
        {
          name: 'Department head',
          approver: { kind: 'resolver', ref: 'department_head' },
          slaHours: 48,
          escalateAfterHours: 24,
          escalateTo: { kind: 'role', ref: 'hr_admin' },
        },
        { name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 48 },
        {
          name: 'Director approval',
          approver: { kind: 'role', ref: 'director' },
          // Demo value: annual budget of ₹12,00,000 or more, in paise.
          conditions: [{ fact: 'amountPaise', op: 'gte', value: '120000000' }],
          slaHours: 72,
        },
      ],
    },
  },
  {
    seedName: 'workflow:leave.request:v1',
    input: {
      entityType: 'leave.request',
      name: 'Leave approval (demo)',
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: 'hr_admin',
      steps: [
        {
          name: 'Reporting manager',
          approver: { kind: 'resolver', ref: 'reporting_manager' },
          slaHours: 24,
          escalateAfterHours: 24,
          escalateTo: { kind: 'role', ref: 'hr_admin' },
        },
        {
          name: 'HR approval',
          approver: { kind: 'role', ref: 'hr_admin' },
          // Demo value: leave longer than five days also needs HR.
          conditions: [{ fact: 'days', op: 'gt', value: 5 }],
          slaHours: 48,
        },
      ],
    },
  },
];

export async function seedApprovals(tx: Executor, orgId: string, seedId: SeedId): Promise<void> {
  for (const [roleKey, permissions] of Object.entries(rolePermissionAdditions)) {
    for (const permission of permissions) {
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
  for (const workflow of workflows) {
    const id = seedId(workflow.seedName);
    const [existing] = await tx
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, id)));
    if (!existing) await insertWorkflowVersion(tx, orgId, workflow.input, { id });
  }
}
