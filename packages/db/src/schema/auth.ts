import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { currentOrgIdSql, id, orgIsolation, timestamps } from './_shared';
import { orgs } from './org';

/*
 * Better Auth tables. Property names are Better Auth's field names (the Drizzle adapter maps by
 * them); column names are snake_case. `org_id` on sessions, accounts and two_factors is filled from
 * the user by a database trigger (migration 0003); on verifications by an auth database hook.
 * Better Auth itself runs on the owner connection, so RLS does not affect it.
 */

export const userType = pgEnum('user_type', ['staff', 'candidate']);
export const userStatus = pgEnum('user_status', ['active', 'disabled']);

/**
 * org_id for auth rows Better Auth inserts without knowing about orgs. The default is NULL outside
 * a scoped transaction; the BEFORE INSERT trigger then copies the user's org (migration 0003), and
 * NOT NULL is checked after the trigger.
 */
const authRowOrgId = () =>
  uuid('org_id')
    .notNull()
    .default(currentOrgIdSql)
    .references(() => orgs.id);

/** A login. Not a person and not an employment: those are separate records (WP-12). */
export const users = pgTable(
  'users',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    emailVerified: boolean('email_verified').notNull().default(false),
    image: text('image'),
    phoneNumber: text('phone_number').unique(),
    phoneNumberVerified: boolean('phone_number_verified').notNull().default(false),
    twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
    userType: userType('user_type').notNull().default('candidate'),
    status: userStatus('status').notNull().default('active'),
    ...timestamps(),
  },
  (t) => [index('users_org_idx').on(t.orgId), orgIsolation(t.orgId)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    orgId: authRowOrgId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    ...timestamps(),
  },
  (t) => [index('sessions_user_idx').on(t.userId), orgIsolation(t.orgId)],
);

export const accounts = pgTable(
  'accounts',
  {
    id: id(),
    orgId: authRowOrgId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    ...timestamps(),
  },
  (t) => [index('accounts_user_idx').on(t.userId), orgIsolation(t.orgId)],
);

/** OTPs and other one-time values. Identifiers are stored hashed (see createAuth). */
export const verifications = pgTable(
  'verifications',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (t) => [index('verifications_identifier_idx').on(t.identifier), orgIsolation(t.orgId)],
);

export const twoFactors = pgTable(
  'two_factors',
  {
    id: id(),
    orgId: authRowOrgId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    secret: text('secret').notNull(),
    backupCodes: text('backup_codes').notNull(),
    verified: boolean('verified').notNull().default(true),
    failedVerificationCount: integer('failed_verification_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
  },
  (t) => [
    index('two_factors_user_idx').on(t.userId),
    index('two_factors_secret_idx').on(t.secret),
    orgIsolation(t.orgId),
  ],
);

/** Fixed-window counters for auth rate limits (per IP and per phone number). */
export const rateLimits = pgTable(
  'rate_limits',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id),
    key: text('key').notNull(),
    count: integer('count').notNull(),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true }).notNull(),
  },
  (t) => [unique('rate_limits_org_key_uq').on(t.orgId, t.key), orgIsolation(t.orgId)],
);
