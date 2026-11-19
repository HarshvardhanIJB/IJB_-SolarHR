import { z } from 'zod';
import { and, asc, desc, eq, gt, isNull, lte, or, sql } from '@solarhr/db/orm';
import { approvalWorkflows, approvalWorkflowSteps, type Executor } from '@solarhr/db';
import { hasPermission } from '../access/actor';
import type { ScopedSession } from '../access/scope';
import { AccessDeniedError, ValidationError } from '../errors';
import { conditionsSchema, type StepCondition } from './facts';
import { approvalPermissions } from './registry';

/*
 * Workflow definitions are data, versioned by effective date. Saving a definition always adds a
 * new version and closes the previous open one at the new version's start; requests keep the
 * version they were submitted under.
 */

const rule = z.object({
  kind: z.enum(['role', 'user', 'resolver']),
  ref: z.string().trim().min(1).max(120),
});

export const workflowStepSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    approver: rule,
    mode: z.enum(['any', 'all']).default('any'),
    conditions: conditionsSchema.default([]),
    slaHours: z
      .number()
      .int()
      .positive()
      .max(24 * 90)
      .nullable()
      .default(null),
    escalateAfterHours: z
      .number()
      .int()
      .min(0)
      .max(24 * 90)
      .nullable()
      .default(null),
    escalateTo: rule.nullable().default(null),
  })
  .refine(
    (step) => step.approver.kind !== 'user' || z.uuid().safeParse(step.approver.ref).success,
    {
      message: 'A user approver needs a user id',
    },
  );

export const workflowInputSchema = z.object({
  entityType: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/),
  name: z.string().trim().min(1).max(120),
  effectiveFrom: z.date(),
  fallbackRoleKey: z.string().trim().min(1).max(60),
  allowRepeatApprover: z.boolean().default(false),
  steps: z.array(workflowStepSchema).min(1).max(12),
});
export type WorkflowInput = z.input<typeof workflowInputSchema>;

export type WorkflowRow = typeof approvalWorkflows.$inferSelect;
export type WorkflowStepRow = typeof approvalWorkflowSteps.$inferSelect;

/** Inserts a workflow version (no permission check). Used by `saveWorkflow` and the seed. */
export async function insertWorkflowVersion(
  executor: Executor,
  orgId: string,
  input: WorkflowInput,
  options: { id?: string; makerId?: string | null } = {},
): Promise<WorkflowRow> {
  const parsed = workflowInputSchema.parse(input);
  const [latest] = await executor
    .select({ version: approvalWorkflows.version })
    .from(approvalWorkflows)
    .where(
      and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.entityType, parsed.entityType)),
    )
    .orderBy(desc(approvalWorkflows.version))
    .limit(1);
  // Close the open version(s) that started earlier; a later-starting version cannot be overtaken.
  await executor
    .update(approvalWorkflows)
    .set({ effectiveTo: parsed.effectiveFrom, updatedAt: sql`now()` })
    .where(
      and(
        eq(approvalWorkflows.orgId, orgId),
        eq(approvalWorkflows.entityType, parsed.entityType),
        isNull(approvalWorkflows.effectiveTo),
        sql`${approvalWorkflows.effectiveFrom} < ${parsed.effectiveFrom}`,
      ),
    );
  const [workflow] = await executor
    .insert(approvalWorkflows)
    .values({
      ...(options.id ? { id: options.id } : {}),
      orgId,
      entityType: parsed.entityType,
      version: (latest?.version ?? 0) + 1,
      name: parsed.name,
      effectiveFrom: parsed.effectiveFrom,
      fallbackRoleKey: parsed.fallbackRoleKey,
      allowRepeatApprover: parsed.allowRepeatApprover,
      createdBy: options.makerId ?? null,
      updatedBy: options.makerId ?? null,
    })
    .returning();
  await executor.insert(approvalWorkflowSteps).values(
    parsed.steps.map((step, index) => ({
      orgId,
      workflowId: workflow!.id,
      stepOrder: index + 1,
      name: step.name,
      approverKind: step.approver.kind,
      approverRef: step.approver.ref,
      mode: step.mode,
      conditions: step.conditions,
      slaHours: step.slaHours,
      escalateAfterHours: step.escalateAfterHours,
      escalationKind: step.escalateTo?.kind ?? null,
      escalationRef: step.escalateTo?.ref ?? null,
    })),
  );
  return workflow!;
}

/** Saves a new version of an org's workflow for an entity type. Needs approvals.workflow.manage. */
export async function saveWorkflow(s: ScopedSession, input: WorkflowInput): Promise<WorkflowRow> {
  if (!hasPermission(s.actor, approvalPermissions['approvals.workflow.manage'])) {
    throw new AccessDeniedError();
  }
  const result = workflowInputSchema.safeParse(input);
  if (!result.success) throw new ValidationError('errors.approvals.invalidWorkflow');
  const workflow = await insertWorkflowVersion(s.tx, s.actor.orgId, input, {
    makerId: s.actor.userId,
  });
  await s.audit({
    action: 'approvals.workflow.version',
    entityType: 'approvals.workflow',
    entityId: workflow.id,
    after: { ...workflow, steps: result.data.steps },
  });
  return workflow;
}

/** The version in force at `at` for an entity type, or undefined. */
export async function findActiveWorkflow(
  s: ScopedSession,
  entityType: string,
  at: Date,
): Promise<WorkflowRow | undefined> {
  const [workflow] = await s.tx
    .select()
    .from(approvalWorkflows)
    .where(
      and(
        eq(approvalWorkflows.orgId, s.actor.orgId),
        eq(approvalWorkflows.entityType, entityType),
        lte(approvalWorkflows.effectiveFrom, at),
        or(isNull(approvalWorkflows.effectiveTo), gt(approvalWorkflows.effectiveTo, at)),
      ),
    )
    .orderBy(desc(approvalWorkflows.effectiveFrom), desc(approvalWorkflows.version))
    .limit(1);
  return workflow;
}

export async function getWorkflowSteps(s: ScopedSession, workflowId: string) {
  const rows = await s.tx
    .select()
    .from(approvalWorkflowSteps)
    .where(
      and(
        eq(approvalWorkflowSteps.orgId, s.actor.orgId),
        eq(approvalWorkflowSteps.workflowId, workflowId),
      ),
    )
    .orderBy(asc(approvalWorkflowSteps.stepOrder));
  return rows.map((row) => ({
    ...row,
    conditions: conditionsSchema.parse(row.conditions) as StepCondition[],
  }));
}

/** All versions for an entity type, newest first. Needs approvals.workflow.manage. */
export async function listWorkflowVersions(s: ScopedSession, entityType: string) {
  if (!hasPermission(s.actor, approvalPermissions['approvals.workflow.manage'])) {
    throw new AccessDeniedError();
  }
  return s.tx
    .select()
    .from(approvalWorkflows)
    .where(
      and(eq(approvalWorkflows.orgId, s.actor.orgId), eq(approvalWorkflows.entityType, entityType)),
    )
    .orderBy(desc(approvalWorkflows.version));
}
