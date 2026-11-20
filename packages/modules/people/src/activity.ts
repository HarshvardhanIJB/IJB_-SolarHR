import { and, desc, eq, inArray, or } from '@solarhr/db/orm';
import { auditLog, personBankAccounts, personIdentifiers, users } from '@solarhr/db';
import { AccessDeniedError, type ScopedSession } from '@solarhr/core';
import { BANK_CHANGE, IDENTIFIER_CHANGE, PERSON_AUDIT } from './permissions';
import { requireFullPerson } from './scope';

/*
 * Activity of one employee record (the Activity tab): every audited change, reveal, approval step
 * and document event about the person, newest first. It needs `people.activity.read` in a scope
 * covering the person. Rows are shown as stored: audit rows never hold identifier values
 * (they are redacted when written), only the kind, record id and the reason given for a reveal.
 */

export interface ActivityItem {
  seq: string;
  at: string;
  action: string;
  actorUserId: string | null;
  actorName: string | null;
  /** Safe, structured detail (kind, section, fields, reason). */
  detail: Record<string, unknown>;
}

const SAFE_KEYS = [
  'kind',
  'section',
  'fields',
  'reason',
  'field',
  'recordId',
  'effectiveFrom',
  'employmentId',
  'employeeCode',
  'typeKey',
  'documentId',
  'versionNo',
  'nominationType',
  'nominees',
  'requestId',
  'status',
  'comment',
] as const;

export async function personActivity(
  s: ScopedSession,
  personId: string,
  limit = 100,
): Promise<ActivityItem[]> {
  const { access } = await requireFullPerson(s, personId);
  if (!access.activity) throw new AccessDeniedError();
  const orgId = s.actor.orgId;
  const identifierIds = await s.tx
    .select({ id: personIdentifiers.id })
    .from(personIdentifiers)
    .where(and(eq(personIdentifiers.orgId, orgId), eq(personIdentifiers.personId, personId)));
  const bankIds = await s.tx
    .select({ id: personBankAccounts.id })
    .from(personBankAccounts)
    .where(and(eq(personBankAccounts.orgId, orgId), eq(personBankAccounts.personId, personId)));
  const rows = await s.tx
    .select({
      seq: auditLog.seq,
      at: auditLog.occurredAt,
      action: auditLog.action,
      actorUserId: auditLog.actorUserId,
      actorName: users.name,
      metadata: auditLog.metadata,
    })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorUserId))
    .where(
      and(
        eq(auditLog.orgId, orgId),
        or(
          and(eq(auditLog.entityType, PERSON_AUDIT), eq(auditLog.entityId, personId)),
          identifierIds.length > 0
            ? and(
                eq(auditLog.entityType, IDENTIFIER_CHANGE),
                inArray(
                  auditLog.entityId,
                  identifierIds.map((row) => row.id),
                ),
              )
            : undefined,
          bankIds.length > 0
            ? and(
                eq(auditLog.entityType, BANK_CHANGE),
                inArray(
                  auditLog.entityId,
                  bankIds.map((row) => row.id),
                ),
              )
            : undefined,
        ),
      ),
    )
    .orderBy(desc(auditLog.seq))
    .limit(limit);
  return rows.map((row) => {
    const metadata = (row.metadata ?? {}) as Record<string, unknown>;
    const detail: Record<string, unknown> = {};
    for (const key of SAFE_KEYS) if (key in metadata) detail[key] = metadata[key];
    return {
      seq: row.seq.toString(),
      at: row.at.toISOString(),
      action: row.action,
      actorUserId: row.actorUserId,
      actorName: row.actorName,
      detail,
    };
  });
}
