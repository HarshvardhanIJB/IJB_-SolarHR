import { sql } from 'drizzle-orm';
import { bigint, check, pgEnum, pgTable, smallint, text, unique, uuid } from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { legalEntities, orgs } from './org';

export const sequenceReset = pgEnum('sequence_reset', ['yearly', 'never']);

/**
 * How a document number looks (CORE-12). An entity-specific row overrides the org default
 * (`legal_entity_id` null). Template tokens: {ENTITY} {YYYY} {YY} {FY} {FY_SHORT} {SEQ:n}.
 * `year_start_month` decides when a yearly counter resets (4 = Indian financial year).
 */
export const sequenceFormats = pgTable(
  'sequence_formats',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    kind: text('kind').notNull(),
    template: text('template').notNull(),
    reset: sequenceReset('reset').notNull(),
    yearStartMonth: smallint('year_start_month').notNull(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('sequence_formats_scope_uq').on(t.orgId, t.legalEntityId, t.kind).nullsNotDistinct(),
    check('sequence_formats_month_ck', sql`${t.yearStartMonth} between 1 and 12`),
    orgIsolation(t.orgId),
  ],
);

/** Counter per org, entity (null = org-wide), kind and period. Incremented by one atomic upsert. */
export const numberSequences = pgTable(
  'number_sequences',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    kind: text('kind').notNull(),
    periodKey: text('period_key').notNull(),
    lastValue: bigint('last_value', { mode: 'bigint' }).notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('number_sequences_scope_uq')
      .on(t.orgId, t.legalEntityId, t.kind, t.periodKey)
      .nullsNotDistinct(),
    orgIsolation(t.orgId),
  ],
);
