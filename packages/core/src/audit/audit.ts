import { and, desc, eq } from '@solarhr/db/orm';
import { auditLog, type Executor } from '@solarhr/db';
import type { Actor } from '../access/actor';

/*
 * Audit writer (CORE-06). Call it with the transaction that makes the change so the entry commits
 * or rolls back with it. Values are serialised to JSON and sensitive keys are redacted; the
 * database rejects UPDATE/DELETE/TRUNCATE on audit_log.
 */

export const REDACTED = '[redacted]';

/** Keys that are always redacted, whatever the resource declares. */
const ALWAYS_REDACT = /(Enc|Bidx|_enc|_bidx|password|secret|token|backupCodes|otp)$/i;

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export function toJsonValue(value: unknown): JsonValue {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return REDACTED;
  if (Array.isArray(value)) return value.map(toJsonValue);
  if (typeof value === 'object') {
    const out: Record<string, JsonValue> = {};
    for (const [key, inner] of Object.entries(value)) out[key] = toJsonValue(inner);
    return out;
  }
  return String(value);
}

/** JSON copy of a record with sensitive keys replaced by "[redacted]". */
export function redactRecord(
  record: Record<string, unknown> | null | undefined,
  sensitiveKeys: Iterable<string> = [],
): Record<string, JsonValue> | null {
  if (!record) return null;
  const sensitive = new Set(sensitiveKeys);
  const out: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(record)) {
    out[key] =
      (sensitive.has(key) || ALWAYS_REDACT.test(key)) && value !== null && value !== undefined
        ? REDACTED
        : toJsonValue(value);
  }
  return out;
}

const IGNORED_FOR_CHANGES = new Set(['updatedAt', 'updatedBy']);

/** Keys whose values differ between `before` and `after` (bookkeeping columns ignored). */
export function changedFields(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
): string[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys]
    .filter((key) => !IGNORED_FOR_CHANGES.has(key))
    .filter(
      (key) =>
        JSON.stringify(toJsonValue(before?.[key])) !== JSON.stringify(toJsonValue(after?.[key])),
    )
    .sort();
}

export interface AuditEntry {
  /** `create`, `update`, `delete`, `reveal`, or a module verb such as `status.submit`. */
  action: string;
  /** Resource type, e.g. `core.department`. */
  entityType: string;
  entityId: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  /** Keys to redact in before/after in addition to the built-in pattern. */
  sensitiveKeys?: Iterable<string>;
  metadata?: Record<string, unknown>;
}

/** Writes one audit row with `executor` (use the transaction that makes the change). */
export async function writeAudit(executor: Executor, actor: Actor, entry: AuditEntry) {
  const sensitive = [...(entry.sensitiveKeys ?? [])];
  const before = redactRecord(entry.before, sensitive);
  const after = redactRecord(entry.after, sensitive);
  const changes =
    entry.before !== undefined && entry.after !== undefined && entry.before && entry.after
      ? changedFields(entry.before, entry.after)
      : null;
  const [row] = await executor
    .insert(auditLog)
    .values({
      orgId: actor.orgId,
      actorType: actor.kind,
      actorUserId: actor.userId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      before,
      after,
      changedFields: changes,
      metadata: entry.metadata ? (toJsonValue(entry.metadata) as Record<string, JsonValue>) : null,
      requestId: actor.request?.requestId ?? null,
      ipAddress: actor.request?.ipAddress ?? null,
      userAgent: actor.request?.userAgent ?? null,
    })
    .returning({ id: auditLog.id, seq: auditLog.seq });
  return row!;
}

export type AuditRow = typeof auditLog.$inferSelect;

/** Activity of one record, newest first. Callers must have checked access to the record. */
export async function listAuditFor(
  executor: Executor,
  input: { orgId: string; entityType: string; entityId: string; limit?: number },
): Promise<AuditRow[]> {
  return executor
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, input.orgId),
        eq(auditLog.entityType, input.entityType),
        eq(auditLog.entityId, input.entityId),
      ),
    )
    .orderBy(desc(auditLog.seq))
    .limit(input.limit ?? 100);
}
