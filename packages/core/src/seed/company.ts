import { and, eq } from '@solarhr/db/orm';
import { approvalWorkflows, type Executor } from '@solarhr/db';
import { insertWorkflowVersion } from '../approvals/workflows';
import { COMPANY_APPROVAL_ENTITY } from '../company/service';

/*
 * Company set-up seed: the approval route for changes to legal entities and locations. A
 * system administrator approves; when the administrator is the one who proposed (a maker never
 * approves their own change), the HR administrator is the fallback. Idempotent.
 */

type SeedId = (name: string) => string;

export async function seedCompany(tx: Executor, orgId: string, seedId: SeedId): Promise<void> {
  const id = seedId(`workflow:${COMPANY_APPROVAL_ENTITY}:v1`);
  const [existing] = await tx
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, id)));
  if (existing) return;
  await insertWorkflowVersion(
    tx,
    orgId,
    {
      entityType: COMPANY_APPROVAL_ENTITY,
      name: 'Company set-up changes',
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: 'hr_admin',
      steps: [{ name: 'Administrator', approver: { kind: 'role', ref: 'admin' }, slaHours: 72 }],
    },
    { id },
  );
}
