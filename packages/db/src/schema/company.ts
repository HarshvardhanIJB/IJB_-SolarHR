import { date, index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { orgs } from './org';

/*
 * Company set-up changes (legal entities, locations, limits in approval routes). One person
 * proposes, another approves; only an approval writes the entity, the location or the new
 * workflow version. The payload holds the proposed values with every identifier already sealed
 * (envelope, blind index, last four), never in clear.
 */

export const companyChangeSubject = pgEnum('company_change_subject', [
  'entity',
  'location',
  'workflow_limit',
]);

export const companyChangeKind = pgEnum('company_change_kind', [
  'create',
  'update',
  'close',
  'delete',
  'set_limit',
]);

export const companyChangeStatus = pgEnum('company_change_status', [
  'pending',
  'approved',
  'rejected',
  'sent_back',
  'withdrawn',
]);

export const companyChangeRequests = pgTable(
  'company_change_requests',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    subject: companyChangeSubject('subject').notNull(),
    kind: companyChangeKind('kind').notNull(),
    status: companyChangeStatus('status').notNull().default('pending'),
    /** The entity or location changed; for a limit, the workflow version it replaces. Null for a create. */
    targetId: uuid('target_id'),
    /** Name for lists and approval titles (an entity, a place, a route; never a person or a number). */
    label: text('label').notNull(),
    /** The proposed values; identifiers are sealed. */
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    /** Date a change takes effect (a close: the last day of use). */
    effectiveOn: date('effective_on'),
    reason: text('reason'),
    /**
     * Scope column: the entity a change is about (null for a new entity and for a limit). No
     * foreign key: the request outlives an entity that its own approval removes.
     */
    legalEntityId: uuid('legal_entity_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    index('company_change_requests_status_idx').on(t.orgId, t.status),
    index('company_change_requests_target_idx').on(t.orgId, t.subject, t.targetId),
    orgIsolation(t.orgId),
  ],
);
