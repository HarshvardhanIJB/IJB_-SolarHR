/*
 * Test-only fixture (not exported from @solarhr/core): a sample module entity, `test.claim`,
 * defined only for tests, with its own table, approval handlers and a four-step workflow.
 */
import { sql } from '@solarhr/db/orm';
import type { Database } from '@solarhr/db';
import { systemActor, type Actor } from '../access/actor';
import { withScope, type ScopedSession } from '../access/scope';
import type { SeededTestDatabase } from '../testing';
import { submitForApproval, type ActionOptions } from './engine';
import type { ApprovalFacts } from './facts';
import { defineApprovalEntity } from './registry';
import { insertWorkflowVersion } from './workflows';

export const CLAIM = 'test.claim';
export const WORKFLOW_START = new Date('2020-01-01T00:00:00Z');

/** What the handlers saw, for assertions. */
export const outcomes: { kind: string; requestId: string; comment: string | null }[] = [];

async function setClaimStatus(s: ScopedSession, id: string, status: string) {
  await s.tx.execute(sql`update test_claims set status = ${status} where id = ${id}::uuid`);
}

defineApprovalEntity({
  entityType: CLAIM,
  onApproved: async ({ trusted, request, comment }) => {
    await setClaimStatus(trusted, request.entityId, 'approved');
    outcomes.push({ kind: 'approved', requestId: request.id, comment });
  },
  onRejected: async ({ trusted, request, comment }) => {
    await setClaimStatus(trusted, request.entityId, 'rejected');
    outcomes.push({ kind: 'rejected', requestId: request.id, comment });
  },
  onSentBack: async ({ trusted, request, comment }) => {
    await setClaimStatus(trusted, request.entityId, 'draft');
    outcomes.push({ kind: 'sent_back', requestId: request.id, comment });
  },
  onWithdrawn: async ({ trusted, request, comment }) => {
    await setClaimStatus(trusted, request.entityId, 'withdrawn');
    outcomes.push({ kind: 'withdrawn', requestId: request.id, comment });
  },
});

export async function createClaimsTable(db: Database): Promise<void> {
  await db.execute(sql`
    create table if not exists test_claims (
      id uuid primary key default gen_random_uuid(),
      org_id uuid not null references orgs(id),
      status text not null default 'draft',
      created_by uuid
    );
    alter table test_claims enable row level security;
    drop policy if exists org_isolation on test_claims;
    create policy org_isolation on test_claims for all to solarhr_app
      using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
      with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);`);
}

/**
 * Four steps: Manager (hiring_manager role, department-scoped; SLA 24h, escalate to director 24h
 * after the reminder); Director if amount ≥ ₹50,000; HR if grade G7/G8; Finance (payroll role)
 * if the department is not Engineering. Values live in the definition, as in production.
 */
export async function createClaimWorkflow(t: SeededTestDatabase): Promise<void> {
  await insertWorkflowVersion(t.client.db, t.orgId, {
    entityType: CLAIM,
    name: 'Test claim approval',
    effectiveFrom: WORKFLOW_START,
    fallbackRoleKey: 'hr_admin',
    steps: [
      {
        name: 'Manager',
        approver: { kind: 'role', ref: 'hiring_manager' },
        slaHours: 24,
        escalateAfterHours: 24,
        escalateTo: { kind: 'role', ref: 'director' },
      },
      {
        name: 'Director',
        approver: { kind: 'role', ref: 'director' },
        conditions: [{ fact: 'amountPaise', op: 'gte', value: '5000000' }],
      },
      {
        name: 'HR',
        approver: { kind: 'role', ref: 'hr_admin' },
        conditions: [{ fact: 'grade', op: 'in', value: ['G7', 'G8'] }],
      },
      {
        name: 'Finance',
        approver: { kind: 'role', ref: 'payroll' },
        conditions: [{ fact: 'departmentId', op: 'neq', value: t.id('department:ENG') }],
      },
    ],
  });
}

export function runner(t: SeededTestDatabase) {
  const db = t.client.db;
  return {
    /** Runs `work` as the seeded user `key` (or the system actor). */
    as: async <R>(key: string | Actor, work: (s: ScopedSession) => Promise<R>): Promise<R> => {
      const actor = typeof key === 'string' ? await t.actor(key) : key;
      return withScope(db, actor, work);
    },
    system: <R>(work: (s: ScopedSession) => Promise<R>) =>
      withScope(db, systemActor(t.orgId), work),
    /** Creates a claim record as `makerKey` and submits it in the same transaction. */
    submitClaim: async (
      makerKey: string,
      facts: Partial<ApprovalFacts> = {},
      options: ActionOptions & { title?: string; entityType?: string } = {},
    ) => {
      const maker = await t.actor(makerKey);
      return withScope(db, maker, async (s) => {
        const result = await s.tx.execute<{ id: string }>(
          sql`insert into test_claims (org_id, created_by) values (${t.orgId}, ${maker.userId}) returning id`,
        );
        const claimId = result.rows[0]!.id;
        const request = await submitForApproval(
          s,
          {
            entityType: options.entityType ?? CLAIM,
            entityId: claimId,
            makerId: maker.userId!,
            title: options.title ?? 'Travel claim',
            facts: {
              amountPaise: 6_000_000n,
              grade: 'G3',
              departmentId: t.id('department:ENG'),
              legalEntityId: t.id('entity:DHE'),
              ...facts,
            },
          },
          options,
        );
        return { claimId, request };
      });
    },
    claimStatus: async (id: string) => {
      const result = await db.execute<{ status: string }>(
        sql`select status from test_claims where id = ${id}::uuid`,
      );
      return result.rows[0]?.status;
    },
  };
}
