import { and, eq, inArray, isNull, lte, sql } from '@solarhr/db/orm';
import {
  documentReminders,
  documents,
  documentTypes,
  orgs,
  rolePermissions,
  roleAssignments,
  roles,
  type Database,
} from '@solarhr/db';
import { businessDate, systemActor } from '../access/actor';
import { ScopedSession, withScope } from '../access/scope';
import { getFieldCipher } from '../crypto/sensitive';
import { notifySafely } from './safe-notify';
import { documentEvents } from './events';

/*
 * Jobs behind the document store: expiry reminders and retention marking. Both take the time as
 * an argument (tests inject it) and are idempotent: a reminder row with a unique key is written
 * before anything is sent, so a second run, or a concurrent one, sends nothing twice.
 */

export interface ExpirySweepResult {
  reminded: number;
  expired: number;
  errors: number;
}

function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = to.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

/** Users who hold `permission` org-wide today (alert recipients; scope-limited holders are skipped). */
async function orgWideHolders(
  s: ScopedSession,
  permission: string,
  today: string,
): Promise<string[]> {
  const rows = await s.tx
    .selectDistinct({ userId: roleAssignments.userId })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .where(
      and(
        eq(roleAssignments.orgId, s.actor.orgId),
        eq(roleAssignments.scopeType, 'all'),
        sql`${roleAssignments.effectiveFrom} <= ${today}`,
        sql`(${roleAssignments.effectiveTo} is null or ${roleAssignments.effectiveTo} >= ${today})`,
        sql`(${rolePermissions.permission} in (${permission}, '*', 'documents.*') and ${rolePermissions.scopeLimit} is null)`,
      ),
    );
  return rows.map((row) => row.userId);
}

/**
 * Finds documents nearing or past expiry and notifies once per lead time (and once on expiry).
 * When the job was down and several lead times have passed, only the tightest is notified; the
 * others are recorded as passed. Recipients: the person, the uploader and org-wide alert holders.
 */
export async function runExpirySweep(
  db: Database,
  options: { now?: Date } = {},
): Promise<ExpirySweepResult> {
  const now = options.now ?? new Date();
  const result: ExpirySweepResult = { reminded: 0, expired: 0, errors: 0 };
  const orgRows = await db.select({ id: orgs.id, timezone: orgs.timezone }).from(orgs);
  for (const org of orgRows) {
    const today = businessDate(org.timezone, now);
    await withScope(db, systemActor(org.id), async (s) => {
      const candidates = await s.tx
        .select({ document: documents, type: documentTypes })
        .from(documents)
        .innerJoin(documentTypes, eq(documentTypes.id, documents.documentTypeId))
        .where(
          and(
            eq(documents.orgId, org.id),
            eq(documents.status, 'active'),
            sql`${documents.expiresOn} is not null`,
            // Nothing can be due before the widest lead time of any type: filter by the type's own lists below.
            eq(documentTypes.expires, true),
          ),
        );
      const holders = await orgWideHolders(s, 'documents.expiry.alert', today);
      for (const { document, type } of candidates) {
        const expiresOn = document.expiresOn!;
        const left = daysBetween(today, expiresOn);
        try {
          // Each unit of work in a savepoint, so one failure leaves the rest intact.
          await s.tx.transaction(async (inner) => {
            const unit = new ScopedSession(inner, s.actor, getFieldCipher());
            const recipients = [
              ...new Set(
                [document.subjectUserId, document.createdBy, ...holders].filter(
                  (id): id is string => Boolean(id),
                ),
              ),
            ];
            if (left < 0) {
              const [claimed] = await inner
                .insert(documentReminders)
                .values({
                  orgId: org.id,
                  documentId: document.id,
                  kind: 'expired',
                  leadDays: 0,
                  forExpiryOn: expiresOn,
                })
                .onConflictDoNothing()
                .returning({ id: documentReminders.id });
              if (!claimed) return;
              await notifySafely(unit, {
                event: documentEvents.expired,
                recipients,
                vars: { typeName: type.name, documentTitle: document.title, expiresOn },
                link: { entityType: 'documents.document', entityId: document.id },
              });
              result.expired += 1;
              return;
            }
            const crossed = [...type.reminderLeadDays]
              .filter((days) => left <= days)
              .sort((a, b) => a - b);
            if (crossed.length === 0) return;
            const tightest = crossed[0]!;
            let notifyNow = false;
            for (const days of crossed) {
              const [claimed] = await inner
                .insert(documentReminders)
                .values({
                  orgId: org.id,
                  documentId: document.id,
                  kind: 'lead',
                  leadDays: days,
                  forExpiryOn: expiresOn,
                  notified: days === tightest,
                })
                .onConflictDoNothing()
                .returning({ id: documentReminders.id });
              if (claimed && days === tightest) notifyNow = true;
            }
            if (!notifyNow) return;
            await notifySafely(unit, {
              event: documentEvents.expiring,
              recipients,
              vars: {
                typeName: type.name,
                documentTitle: document.title,
                expiresOn,
                daysLeft: left,
              },
              link: { entityType: 'documents.document', entityId: document.id },
            });
            result.reminded += 1;
          });
        } catch (error) {
          result.errors += 1;
          console.warn(
            `[documents] expiry reminder failed for ${document.id}: ${(error as Error).name}`,
          );
        }
      }
    });
  }
  return result;
}

export interface RetentionSweepResult {
  marked: number;
}

/**
 * Marks documents past their retention date as `purge_due` and tells the alert holders. It never
 * deletes anything: purging needs the explicit, audited `confirmPurge` step.
 */
export async function runRetentionSweep(
  db: Database,
  options: { now?: Date } = {},
): Promise<RetentionSweepResult> {
  const now = options.now ?? new Date();
  let marked = 0;
  const orgRows = await db.select({ id: orgs.id, timezone: orgs.timezone }).from(orgs);
  for (const org of orgRows) {
    const today = businessDate(org.timezone, now);
    await withScope(db, systemActor(org.id), async (s) => {
      const due = await s.tx
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(
            eq(documents.orgId, org.id),
            inArray(documents.status, ['active', 'deleted']),
            lte(documents.retentionUntil, today),
            isNull(documents.purgedAt),
            // What a legal hold covers is not even offered for purging.
            sql`not document_is_held(${documents.id})`,
          ),
        )
        .for('update');
      // Kept without knowing whose it is: said aloud, so the owner type gets mapped.
      const unplaced = await s.tx.execute<{ type: string }>(sql`
        select distinct owner_entity_type as type from documents
         where org_id = ${org.id}::uuid and status in ('active', 'deleted') and purged_at is null
           and retention_until <= ${today} and not document_owner_is_mapped(owner_entity_type)
           and document_is_held(id)`);
      for (const row of unplaced.rows) {
        console.warn(
          `[documents] retention: ${row.type} is mapped to no person; kept under a hold`,
        );
      }
      if (due.length === 0) return;
      await s.tx
        .update(documents)
        .set({ status: 'purge_due', purgeMarkedAt: now })
        .where(
          and(
            eq(documents.orgId, org.id),
            inArray(
              documents.id,
              due.map((row) => row.id),
            ),
          ),
        );
      for (const row of due) {
        await s.audit({
          action: 'document.retention.due',
          entityType: 'documents.document',
          entityId: row.id,
          metadata: { today },
        });
      }
      marked += due.length;
      const holders = await orgWideHolders(s, 'documents.expiry.alert', today);
      await notifySafely(s, {
        event: documentEvents.retentionDue,
        recipients: holders,
        vars: { count: due.length },
      });
    });
  }
  return { marked };
}
