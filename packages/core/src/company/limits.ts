import { z } from 'zod';
import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { companyChangeRequests, type Executor } from '@solarhr/db';
import { hasPermission } from '../access/actor';
import type { ScopedSession } from '../access/scope';
import type { StepCondition } from '../approvals/facts';
import {
  findActiveWorkflow,
  getWorkflowSteps,
  insertWorkflowVersion,
  type WorkflowInput,
} from '../approvals/workflows';
import { approvalPermissions } from '../approvals/registry';
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from '../errors';

/*
 * Limits in approval routes (Settings › Company › Limits in approval routes).
 *
 * A route ships with some steps that apply only above a limit ("leave of more than 5 days also goes
 * to HR"). The limit is company policy, so on a real site the release ships the step WITHOUT it and
 * the step applies to every request (`withoutDemoValues`, reference/items.ts). The administrator
 * proposes the limit here; a second user approves; the approval writes a NEW version of the workflow
 * (all else copied) and closes the old one at that moment. A request already in flight keeps the
 * version it was submitted under, so its route does not change under it. A later release never
 * replaces the new version: its reference key is in the ledger and is never applied again.
 *
 * This is not a workflow designer. Only the conditions the shipped workflows had can be given a
 * value: the list below. What a full editor would need is in the handoff.
 */

export interface LimitSlot {
  key: string;
  entityType: string;
  /** The step the limit belongs to, by name. */
  stepName: string;
  /** The fact the step compares, and how. */
  fact: string;
  op: 'gt' | 'gte' | 'lt' | 'lte';
  min: number;
  max: number;
}

/**
 * The limits the shipped workflows had, one per number or amount condition a real site loses.
 * (The requisition's amount limit of the first core version is not listed: the recruitment module's
 * own version, in force from 2024-05-01, compares the grade rank instead.) A test applies the demo
 * and the real-site release and checks each slot against both.
 */
export const LIMIT_SLOTS: readonly LimitSlot[] = [
  {
    key: 'leave_hr_days',
    entityType: 'leave.request',
    stepName: 'HR approval',
    fact: 'days',
    op: 'gt',
    min: 0,
    max: 366,
  },
  {
    key: 'requisition_director_rank',
    entityType: 'recruitment.requisition',
    stepName: 'Director approval',
    fact: 'gradeRank',
    op: 'lte',
    min: 0,
    max: 20,
  },
  {
    key: 'offer_director_rank',
    entityType: 'offers.offer_version',
    stepName: 'Director approval (senior grade)',
    fact: 'gradeRank',
    op: 'lte',
    min: 0,
    max: 20,
  },
];

export const limitProposalSchema = z.object({
  slot: z.string().min(1).max(60),
  value: z.number().int(),
  reason: z
    .string()
    .trim()
    .max(500)
    .nullish()
    .transform((v) => (v ? v : null)),
});
export type LimitProposal = z.input<typeof limitProposalSchema>;

export interface LimitView {
  slot: string;
  entityType: string;
  stepName: string;
  workflowName: string;
  op: LimitSlot['op'];
  min: number;
  max: number;
  /** The limit in force, or null: the step applies to every request. */
  value: number | null;
  /** A proposed limit waiting for a second person. */
  pending: { id: string; value: number } | null;
}

function requireManage(s: ScopedSession) {
  if (!hasPermission(s.actor, approvalPermissions['approvals.workflow.manage']))
    throw new AccessDeniedError();
}

async function pendingFor(s: ScopedSession, slot: string) {
  const [row] = await s.tx
    .select({ id: companyChangeRequests.id, payload: companyChangeRequests.payload })
    .from(companyChangeRequests)
    .where(
      and(
        eq(companyChangeRequests.orgId, s.actor.orgId),
        eq(companyChangeRequests.subject, 'workflow_limit'),
        inArray(companyChangeRequests.status, ['pending', 'sent_back']),
        sql`${companyChangeRequests.payload}->>'slot' = ${slot}`,
      ),
    );
  return row ?? null;
}

/** What the active version of a route says about one slot, or null when the route has no such step. */
async function currentOf(s: ScopedSession, slot: LimitSlot) {
  const workflow = await findActiveWorkflow(s, slot.entityType, new Date());
  if (!workflow) return null;
  const steps = await getWorkflowSteps(s, workflow.id);
  const step = steps.find((row) => row.name === slot.stepName);
  if (!step) return null;
  const condition = step.conditions.find((c) => c.fact === slot.fact);
  const value = condition && typeof condition.value === 'number' ? condition.value : null;
  return { workflow, steps, value };
}

/** The limits of this organisation's routes, set or not. Needs `approvals.workflow.manage`. */
export async function listLimits(s: ScopedSession): Promise<LimitView[]> {
  requireManage(s);
  const out: LimitView[] = [];
  for (const slot of LIMIT_SLOTS) {
    const current = await currentOf(s, slot);
    if (!current) continue;
    const pending = await pendingFor(s, slot.key);
    const proposed = pending ? Number((pending.payload as { value?: unknown }).value) : null;
    out.push({
      slot: slot.key,
      entityType: slot.entityType,
      stepName: slot.stepName,
      workflowName: current.workflow.name,
      op: slot.op,
      min: slot.min,
      max: slot.max,
      value: current.value,
      pending: pending && proposed !== null ? { id: pending.id, value: proposed } : null,
    });
  }
  return out;
}

/**
 * The route's current version as input for a new one, with `slot`'s condition set to `value`
 * (every other step, condition, approver and hour copied as it is).
 */
export async function routeWithLimit(
  s: ScopedSession,
  slot: LimitSlot,
  value: number,
  effectiveFrom: Date,
): Promise<WorkflowInput> {
  const current = await currentOf(s, slot);
  if (!current) throw new NotFoundError('errors.company.limitRoute');
  const { workflow, steps } = current;
  return {
    entityType: workflow.entityType,
    name: workflow.name,
    effectiveFrom,
    fallbackRoleKey: workflow.fallbackRoleKey,
    allowRepeatApprover: workflow.allowRepeatApprover,
    steps: steps.map((step) => {
      const conditions: StepCondition[] =
        step.name === slot.stepName
          ? [
              ...step.conditions.filter((c) => c.fact !== slot.fact),
              { fact: slot.fact, op: slot.op, value },
            ]
          : step.conditions;
      return {
        name: step.name,
        approver: { kind: step.approverKind, ref: step.approverRef },
        mode: step.mode,
        conditions,
        slaHours: step.slaHours,
        escalateAfterHours: step.escalateAfterHours,
        escalateTo:
          step.escalationKind && step.escalationRef
            ? { kind: step.escalationKind, ref: step.escalationRef }
            : null,
      };
    }),
  };
}

export function findLimitSlot(key: unknown): LimitSlot {
  const slot = LIMIT_SLOTS.find((candidate) => candidate.key === key);
  if (!slot) throw new ValidationError('errors.company.limitUnknown');
  return slot;
}

/** Writes the new version of the route an approved limit asks for. Runs in the approval's transaction. */
export async function applyLimit(
  trusted: ScopedSession,
  ex: Executor,
  input: { slot: string; value: number; by: string | null },
): Promise<{ workflowId: string; version: number }> {
  const slot = findLimitSlot(input.slot);
  const route = await routeWithLimit(trusted, slot, input.value, new Date());
  const created = await insertWorkflowVersion(ex, trusted.actor.orgId, route, {
    makerId: input.by,
  });
  return { workflowId: created.id, version: created.version };
}

/** What `proposeLimit` hands the request recorder. */
export interface LimitProposalPlan {
  slot: LimitSlot;
  value: number;
  reason: string | null;
  workflowId: string;
  label: string;
}

/** Checks a proposed limit against the slot and the route in force. Needs `approvals.workflow.manage`. */
export async function planLimit(s: ScopedSession, raw: LimitProposal): Promise<LimitProposalPlan> {
  requireManage(s);
  let parsed: z.output<typeof limitProposalSchema>;
  try {
    parsed = limitProposalSchema.parse(raw);
  } catch {
    throw new ValidationError('errors.company.invalid');
  }
  const slot = findLimitSlot(parsed.slot);
  if (parsed.value < slot.min || parsed.value > slot.max)
    throw new ValidationError('errors.company.limitRange');
  const current = await currentOf(s, slot);
  if (!current) throw new NotFoundError('errors.company.limitRoute');
  if (current.value === parsed.value) throw new ValidationError('errors.company.nothingChanged');
  if (await pendingFor(s, slot.key)) throw new ConflictError('errors.company.changePending');
  return {
    slot,
    value: parsed.value,
    reason: parsed.reason,
    workflowId: current.workflow.id,
    label: `${current.workflow.name}: ${slot.stepName}`,
  };
}
