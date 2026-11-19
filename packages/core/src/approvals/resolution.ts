import { and, eq, sql } from '@solarhr/db/orm';
import { users } from '@solarhr/db';
import type { ScopedSession } from '../access/scope';
import {
  getApproverResolver,
  type ApprovalRequestRow,
  type ApproverResolverInput,
} from './registry';
import type { ApprovalFacts } from './facts';

export type ApproverKind = 'role' | 'user' | 'resolver';

export interface ApproverRule {
  kind: ApproverKind;
  ref: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Built-in resolver for `role`: active staff holding the role on the date, in an assignment whose
 * scope covers the request (org-wide; the request's legal entity; or a department that is the
 * request's department or one of its parents). Team and self assignments never qualify.
 */
export async function resolveRoleHolders(input: ApproverResolverInput): Promise<string[]> {
  const { session: s, request, ref: roleKey, onDate } = input;
  const orgId = s.actor.orgId;
  const result = await s.tx.execute<{ user_id: string }>(sql`
    with recursive ancestors(id, parent_id) as (
      select d.id, d.parent_id from departments d
       where d.org_id = ${orgId} and d.id = ${request.departmentId}::uuid
      union
      select p.id, p.parent_id from departments p
        join ancestors a on p.id = a.parent_id
       where p.org_id = ${orgId}
    )
    select distinct ra.user_id
      from role_assignments ra
      join roles r on r.id = ra.role_id
      join users u on u.id = ra.user_id
     where ra.org_id = ${orgId} and r.org_id = ${orgId} and u.org_id = ${orgId}
       and r.key = ${roleKey}
       and u.status = 'active' and u.user_type = 'staff'
       and ra.effective_from <= ${onDate}::date
       and (ra.effective_to is null or ra.effective_to >= ${onDate}::date)
       and (ra.scope_type = 'all'
         or (ra.scope_type = 'entity' and ra.scope_ref = ${request.legalEntityId}::uuid)
         or (ra.scope_type = 'department' and ra.scope_ref in (select id from ancestors)))
     order by ra.user_id`);
  return result.rows.map((row) => row.user_id);
}

/** Built-in resolver for `user`: that user, when they are active staff of the org. */
export async function resolveSpecificUser(input: ApproverResolverInput): Promise<string[]> {
  if (!UUID.test(input.ref)) return [];
  const [row] = await input.session.tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.orgId, input.session.actor.orgId),
        eq(users.id, input.ref),
        eq(users.status, 'active'),
        eq(users.userType, 'staff'),
      ),
    );
  return row ? [row.id] : [];
}

/** User ids a rule resolves to (before maker-checker exclusions). Never throws for bad data. */
export async function resolveRule(
  s: ScopedSession,
  rule: ApproverRule,
  context: { request: ApprovalRequestRow; facts: ApprovalFacts; onDate: string },
): Promise<string[]> {
  const input: ApproverResolverInput = { session: s, ...context, ref: rule.ref };
  if (rule.kind === 'role') return resolveRoleHolders(input);
  if (rule.kind === 'user') return resolveSpecificUser(input);
  const resolver = getApproverResolver(rule.ref);
  if (!resolver) return [];
  const ids = await resolver(input);
  // Keep only active staff of this org, whatever the resolver returned.
  const valid: string[] = [];
  for (const id of new Set(ids)) {
    if ((await resolveSpecificUser({ ...input, ref: id })).length > 0) valid.push(id);
  }
  return valid;
}
