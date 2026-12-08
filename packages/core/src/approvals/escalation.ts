import { and, eq, isNotNull, isNull, lt, lte, sql } from '@solarhr/db/orm';
import {
  approvalAssignments,
  approvalRequests,
  approvalRequestSteps,
  type Database,
} from '@solarhr/db';
import { systemActor } from '../access/actor';
import { withScope, type ScopedSession } from '../access/scope';
import { escalateStep, remindStep, rerouteSubjectAssignments } from './engine';
import { notSubjectOfRequest } from './subject';

/*
 * SLA sweep, run by the worker's `approvals.sla-sweep` job. For each active step past its SLA:
 *   1. a reminder to the pending approvers (once: `reminded_at` is claimed atomically);
 *   2. `escalate_after_hours` after that reminder, and on a later sweep, escalation to the step's
 *      escalation target, or the fallback role when none is set (once: `escalated_at`).
 * Claims are conditional UPDATEs, so concurrent or repeated runs with the same clock do nothing
 * twice. The clock is injected (`now`), so tests do not wait.
 * Before both, any pending assignment held by the subject of its request (made before the subject
 * rule, or left by a person linked to a login later) is taken off and the step re-routed.
 */

export interface SweepResult {
  reminded: number;
  escalated: number;
  /** Requests whose subject held an assignment, re-routed. */
  rerouted: number;
}

async function sweepOrg(
  s: ScopedSession,
  now: Date,
): Promise<SweepResult & { rerouteErrors: number }> {
  const { rerouted, errors: rerouteErrors } = await rerouteSubjectAssignments(s, now);
  const org = eq(approvalRequestSteps.orgId, s.actor.orgId);
  // Escalate first, so a step reminded by this sweep is never escalated by the same sweep.
  const toEscalate = await s.tx
    .update(approvalRequestSteps)
    .set({ escalatedAt: now, updatedAt: now })
    .where(
      and(
        org,
        eq(approvalRequestSteps.status, 'active'),
        isNull(approvalRequestSteps.escalatedAt),
        isNotNull(approvalRequestSteps.remindedAt),
        lt(approvalRequestSteps.remindedAt, now),
        sql`${approvalRequestSteps.remindedAt} + make_interval(hours => coalesce(${approvalRequestSteps.escalateAfterHours}, 0)) <= ${now}`,
      ),
    )
    .returning();
  for (const step of toEscalate) await escalateStep(s, step, now);

  const toRemind = await s.tx
    .update(approvalRequestSteps)
    .set({ remindedAt: now, updatedAt: now })
    .where(
      and(
        org,
        eq(approvalRequestSteps.status, 'active'),
        isNull(approvalRequestSteps.remindedAt),
        isNotNull(approvalRequestSteps.slaDueAt),
        lte(approvalRequestSteps.slaDueAt, now),
      ),
    )
    .returning();
  for (const step of toRemind) await remindStep(s, step, now);
  return { reminded: toRemind.length, escalated: toEscalate.length, rerouted, rerouteErrors };
}

/**
 * Runs the sweep for every org with an overdue step. Finding those orgs reads across orgs on the
 * owner connection (a trusted system job); each org's work runs in its own scoped transaction as
 * the system actor, so one org's failure does not block the others.
 */
export async function runSlaSweep(
  db: Database,
  options: { now?: Date } = {},
): Promise<SweepResult & { errors: number }> {
  const now = options.now ?? new Date();
  const due = await db
    .selectDistinct({ orgId: approvalRequestSteps.orgId })
    .from(approvalRequestSteps)
    .where(
      and(
        eq(approvalRequestSteps.status, 'active'),
        isNull(approvalRequestSteps.escalatedAt),
        lte(approvalRequestSteps.slaDueAt, now),
      ),
    );
  const stale = await db
    .selectDistinct({ orgId: approvalAssignments.orgId })
    .from(approvalAssignments)
    .innerJoin(approvalRequests, eq(approvalRequests.id, approvalAssignments.requestId))
    .where(
      and(
        eq(approvalAssignments.status, 'pending'),
        eq(approvalRequests.status, 'pending'),
        sql`not ${notSubjectOfRequest(approvalAssignments.approverId)}`,
      ),
    );
  const orgIds = [...new Set([...due, ...stale].map((row) => row.orgId))];
  const total = { reminded: 0, escalated: 0, rerouted: 0, errors: 0 };
  for (const orgId of orgIds) {
    try {
      const result = await withScope(db, systemActor(orgId), (s) => sweepOrg(s, now));
      total.reminded += result.reminded;
      total.escalated += result.escalated;
      total.rerouted += result.rerouted;
      total.errors += result.rerouteErrors;
    } catch (error) {
      total.errors += 1;
      console.error(`[approvals] SLA sweep failed for org ${orgId}:`, (error as Error).name);
    }
  }
  return total;
}
