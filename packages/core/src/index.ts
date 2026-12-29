export const packageName = '@solarhr/core' as const;
export { envSchema, getEnv, mergeEnvSource, parseEnv, resetEnvCache } from './env';
export * from './config-check';
export type { Env } from './env';
export * from './errors';

// Access control
export * from './access/permissions';
export {
  businessDate,
  grantsFor,
  hasPermission,
  loadActor,
  scopeOrder,
  systemActor,
  type Actor,
  type Grant,
  type RequestMeta,
  type ScopeType,
} from './access/actor';
export * from './access/subjects';
export {
  assertNotMaker,
  defineResource,
  ScopedSession,
  withScope,
  type ListOptions,
  type ResourceDef,
  type ScopedTable,
  type SensitiveField,
} from './access/scope';
export * from './resources';

// Audit
export {
  changedFields,
  listAuditFor,
  REDACTED,
  redactRecord,
  writeAudit,
  type AuditEntry,
  type AuditRow,
} from './audit/audit';

// Field encryption
export * from './crypto/field-cipher';
export * from './crypto/sensitive';

// Sequences
export * from './sequences/sequences';

// Locations
export * from './geo';
export * from './images/jpeg';

// Auth
export * from './auth/auth';
export * from './auth/otp-sender';
export * from './auth/demo';
export * from './auth/demo-marker';
export * from './auth/provision';
export * from './auth/admin';
export { consumeRateLimit, type RateLimitRule } from './auth/rate-limit';

// Approvals (CORE-05)
export * from './approvals/index';

// Notifications (CORE-07)
export * from './notifications/index';
export * from './calendar/index';
export * from './reference/index';
export * from './setup/index';

// Company set-up: legal entities, locations, limits in approval routes
export * from './company/index';
