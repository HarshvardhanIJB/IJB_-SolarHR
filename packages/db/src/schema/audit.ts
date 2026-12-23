import { sql } from 'drizzle-orm';
import { bigint, index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { orgIsolation } from './_shared';
import { orgs } from './org';

export const actorType = pgEnum('actor_type', ['user', 'system']);

/**
 * Append-only audit trail (CORE-06). Written in the same transaction as the change by the core
 * audit writer, with sensitive values redacted. UPDATE, DELETE and TRUNCATE are rejected by
 * triggers (migration 0003) and `solarhr_app` only has SELECT and INSERT.
 *
 * Rows whose `entity_type` starts with `confidential.` (WP-53, confidential matters) are readable only
 * by the committee of the matter and by whoever wrote them: a RESTRICTIVE policy `confidential_audit`
 * added by migration 0042_helpdesk (hand-written SQL, not declared here). Every other row is unaffected.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Monotonic order for activity feeds (timestamps tie within a transaction). */
    seq: bigint('seq', { mode: 'bigint' }).generatedAlwaysAsIdentity().notNull(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    actorType: actorType('actor_type').notNull(),
    /** No foreign key on purpose: audit rows must outlive anything they mention. */
    actorUserId: uuid('actor_user_id'),
    /** `create` | `update` | `delete` | `reveal` | module-specific verbs such as `status.approve`. */
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    before: jsonb('before'),
    after: jsonb('after'),
    changedFields: text('changed_fields').array(),
    metadata: jsonb('metadata'),
    requestId: text('request_id'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
  },
  (t) => [
    index('audit_log_entity_idx').on(t.orgId, t.entityType, t.entityId, t.seq),
    index('audit_log_actor_idx').on(t.orgId, t.actorUserId, t.seq),
    orgIsolation(t.orgId),
  ],
);
