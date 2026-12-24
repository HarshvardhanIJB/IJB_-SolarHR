import { approvalPermissions as a } from '../approvals/registry';
import type { WorkflowInput } from '../approvals/workflows';
import { notificationPermissions as n } from '../notifications/service';
import type { ReferenceContext } from '../reference/index';
import { grantOnce, workflowOnce } from '../reference/items';

/*
 * WP-02 reference data: approval and notification permissions on the starter roles, and two
 * workflows. Their "(demo)" names and thresholds reach only the demo organisation; a real site gets
 * the same steps with no thresholds (packages/core/src/reference/items.ts).
 */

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
    // Changes to legal entities and locations (Settings › Company). An administrator decides; when
    // the administrator proposed it, the HR administrator is the fallback. No thresholds.
    seedName: 'workflow:core.company_change:v1',
    input: {
      entityType: 'core.company_change',
      name: 'Company set-up changes',
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: 'hr_admin',
      steps: [{ name: 'Administrator', approver: { kind: 'role', ref: 'admin' }, slaHours: 72 }],
    },
  },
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

/** Approval and notification grants on the starter roles, and the two core workflows. */
export async function approvalsReference(ctx: ReferenceContext): Promise<void> {
  await grantOnce(ctx, 'core', rolePermissionAdditions, '');
  for (const workflow of workflows) {
    await workflowOnce(ctx, 'core', workflow.seedName, workflow.input);
  }
}
