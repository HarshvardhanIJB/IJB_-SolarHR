import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { roles, scopeType } from './access';
import { approvalRequests } from './approvals';
import { users } from './auth';
import { id, orgIsolation } from './_shared';
import { orgs } from './org';

/*
 * Access administration: logins for people who exist, first sign-in by a one-time invitation, and
 * every change to someone's access (roles, state, contact, second factor, recovery) as one history.
 *
 * The application role may only read these tables; core writes them with the table owner's rights
 * (as it does for logins), so a row cannot be forged by code running in a scoped transaction. A
 * trigger on `users` (migration 0044) refuses a change to the contact, state or second factor of a
 * guarded login unless the transaction names an approved change made by two people.
 */

export const accessChangeKind = pgEnum('access_change_kind', [
  'login_created',
  'invitation_created',
  'role_grant',
  'role_remove',
  'first_appointment',
  'disable',
  'enable',
  'end_sessions',
  'reset_two_factor',
  'change_phone',
  'change_email',
  'recover',
]);

export const accessChangeStatus = pgEnum('access_change_status', [
  'pending',
  'approved',
  'applied',
  'rejected',
  'withdrawn',
]);

/** One change to one person's access, proposed by one user and, where needed, approved by another. */
export const accessChanges = pgTable(
  'access_changes',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    targetUserId: uuid('target_user_id')
      .notNull()
      .references(() => users.id),
    kind: accessChangeKind('kind').notNull(),
    status: accessChangeStatus('status').notNull(),
    /** Role grants and removals: the role, the scope and (for a removal) the assignment ended. */
    roleId: uuid('role_id').references(() => roles.id),
    scopeType: scopeType('scope_type'),
    scopeRef: uuid('scope_ref'),
    /** The assignment a removal ends (no foreign key: an assignment that had not started is deleted). */
    roleAssignmentId: uuid('role_assignment_id'),
    /** A new phone number or e-mail address while the change waits. Never written to the audit log. */
    newValue: text('new_value'),
    reason: text('reason'),
    /** True when a second user had to approve it. */
    needsSecondUser: boolean('needs_second_user').notNull().default(false),
    proposedBy: uuid('proposed_by').references(() => users.id),
    decidedBy: uuid('decided_by').references(() => users.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    approvalRequestId: uuid('approval_request_id').references(() => approvalRequests.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('access_changes_target_idx').on(t.orgId, t.targetUserId, t.createdAt),
    // The first administrator appoints one further administrator alone, once per organisation, ever.
    uniqueIndex('access_changes_first_appointment_uq')
      .on(t.orgId)
      .where(sql`${t.kind} = 'first_appointment'`),
    check(
      'access_changes_role_ck',
      sql`(${t.kind} not in ('role_grant', 'first_appointment') or (${t.roleId} is not null and ${t.scopeType} is not null)) and (${t.kind} <> 'role_remove' or ${t.roleAssignmentId} is not null)`,
    ),
    check(
      'access_changes_two_people_ck',
      sql`${t.decidedBy} is null or ${t.proposedBy} is null or ${t.decidedBy} <> ${t.proposedBy}`,
    ),
    check(
      'access_changes_not_own_ck',
      sql`(${t.proposedBy} is null or ${t.proposedBy} <> ${t.targetUserId}) and (${t.decidedBy} is null or ${t.decidedBy} <> ${t.targetUserId})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * A one-time link to set the first password. Only the SHA-256 of the token is kept; the token is shown
 * once. Used once, short-lived; a newer invitation for the same login cancels the older one.
 */
export const loginInvitations = pgTable(
  'login_invitations',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull(),
    createdBy: uuid('created_by').references(() => users.id),
    /** The recovery it belongs to, when it was issued to the approver of one. */
    accessChangeId: uuid('access_change_id').references(() => accessChanges.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('login_invitations_token_uq').on(t.tokenHash),
    index('login_invitations_user_idx').on(t.orgId, t.userId, t.createdAt),
    uniqueIndex('login_invitations_change_uq')
      .on(t.accessChangeId)
      .where(sql`${t.accessChangeId} is not null`),
    orgIsolation(t.orgId),
  ],
);

/**
 * A login that needs a second user for any change to its contact, state or second factor, whatever
 * roles it holds: a module marks it (the helpdesk, for a committee member) with core's
 * `markAccountGuarded` and unmarks it with `unmarkAccountGuarded`.
 */
export const accountGuards = pgTable(
  'account_guards',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    /** Who set it, for example `helpdesk.committee`. */
    source: text('source').notNull(),
    /** The source's own record (a committee id), or '' when there is none. */
    sourceRef: text('source_ref').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('account_guards_uq').on(t.orgId, t.userId, t.source, t.sourceRef),
    orgIsolation(t.orgId),
  ],
);
