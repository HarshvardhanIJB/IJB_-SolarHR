import { and, desc, eq, inArray, isNotNull, isNull, lt, notExists, or, sql } from '@solarhr/db/orm';
import {
  billCaptures,
  billReaderRequests,
  billReaderSettings,
  billReads,
  expenseClaims,
  users,
  type Database,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  defineApprovalEntity,
  hasPermission,
  submitForApproval,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import { now as clockNow } from '../clock';
import { expensePermissions as p } from '../permissions';
import { sweepFailure, type SweepFailure } from '../sweep';
import { readerConfigFrom, type ReaderConfig } from './reader';
import {
  abandonOpenReads,
  FAILING_STREAK,
  NOT_SENT,
  problemFrom,
  readerAvailability,
  type ReaderAvailability,
  type ReaderProblem,
} from './service';

/*
 * The company's switch for reading bill photos, and how long a bill's place is kept. Switching on
 * sends bill images, with the names, vendors and amounts on them, to an outside provider: one
 * person asks and another approves, and both are shown the sentence that says so. Switching off is
 * one person's act, takes effect at once and drops the readings under way.
 */

export const READER_SWITCH_ENTITY = 'expenses.bill_reader_switch';

/** The sentence both people agree to; kept with the request. */
export const READER_STATEMENT =
  'With reading switched on, the image or PDF of each bill, with the names, vendor and amounts on it, is sent to Anthropic, the model provider, to be read. A photo goes as its picture only; a PDF goes as it is, with its document details. No employee name, id or company name is added.';

export interface ReaderSettingsView {
  enabled: boolean;
  availability: ReaderAvailability;
  model: string;
  statement: string;
  /** Reads are failing for a reason that is not the bills' own. */
  problem: ReaderProblem | null;
  retentionDays: number | null;
  canManage: boolean;
  pending: {
    requestId: string;
    approvalRequestId: string | null;
    requestedByName: string;
    mine: boolean;
  } | null;
}

function requireManage(s: ScopedSession): void {
  if (!hasPermission(s.actor, p['expenses.reader.manage']) || !s.actor.userId) {
    throw new AccessDeniedError();
  }
}

async function settingsRow(s: ScopedSession) {
  const [row] = await s.tx
    .select()
    .from(billReaderSettings)
    .where(eq(billReaderSettings.orgId, s.actor.orgId));
  return row;
}

export async function readerSettings(
  s: ScopedSession,
  config: ReaderConfig = readerConfigFrom(process.env),
): Promise<ReaderSettingsView> {
  if (
    !hasPermission(s.actor, p['expenses.reader.manage']) &&
    !hasPermission(s.actor, p['expenses.settings.read'])
  ) {
    throw new AccessDeniedError();
  }
  const row = await settingsRow(s);
  const [open] = await s.tx
    .select({ request: billReaderRequests, name: users.name })
    .from(billReaderRequests)
    .leftJoin(users, eq(users.id, billReaderRequests.requestedBy))
    .where(
      and(eq(billReaderRequests.orgId, s.actor.orgId), eq(billReaderRequests.status, 'pending')),
    )
    .orderBy(desc(billReaderRequests.createdAt))
    .limit(1);
  const canManage = hasPermission(s.actor, p['expenses.reader.manage']);
  // What is wrong with reading is for whoever can put it right. Only reads that were sent count: a
  // skipped, stopped or unsent one says nothing about the provider.
  const latest = canManage
    ? await s.tx
        .select({
          state: billReads.state,
          errorCode: billReads.errorCode,
          requestedBy: billReads.requestedBy,
        })
        .from(billReads)
        .where(
          and(
            eq(billReads.orgId, s.actor.orgId),
            inArray(billReads.state, ['done', 'failed', 'timed_out']),
            sql`${billReads.errorCode} is distinct from ${NOT_SENT}`,
          ),
        )
        .orderBy(desc(billReads.finishedAt), desc(billReads.requestedAt))
        .limit(FAILING_STREAK)
    : [];
  return {
    enabled: row?.enabled ?? false,
    availability: await readerAvailability(s.tx, s.actor.orgId, config),
    model: config.model,
    statement: READER_STATEMENT,
    problem: problemFrom(latest),
    retentionDays: row?.coordinateRetentionDays ?? null,
    canManage,
    pending: open
      ? {
          requestId: open.request.id,
          approvalRequestId: open.request.approvalRequestId,
          requestedByName: open.name ?? '',
          mine: open.request.requestedBy === s.actor.userId,
        }
      : null,
  };
}

/** Asks for reading to be switched on; a second person approves it. */
export async function askReaderOn(s: ScopedSession): Promise<{ approvalRequestId: string }> {
  requireManage(s);
  if ((await settingsRow(s))?.enabled) throw new ConflictError('errors.expenses.readerAlreadyOn');
  const [open] = await s.tx
    .select({ id: billReaderRequests.id })
    .from(billReaderRequests)
    .where(
      and(eq(billReaderRequests.orgId, s.actor.orgId), eq(billReaderRequests.status, 'pending')),
    );
  if (open) throw new ConflictError('errors.expenses.readerAlreadyAsked');
  const [request] = await s.tx
    .insert(billReaderRequests)
    .values({
      orgId: s.actor.orgId,
      statement: READER_STATEMENT,
      requestedBy: s.actor.userId!,
    })
    .returning();
  const approval = await submitForApproval(s, {
    entityType: READER_SWITCH_ENTITY,
    entityId: request!.id,
    makerId: s.actor.userId!,
    title: 'Switch on reading of bill photos (images go to the model provider)',
    facts: {},
  });
  await s.tx
    .update(billReaderRequests)
    .set({ approvalRequestId: approval.id })
    .where(eq(billReaderRequests.id, request!.id));
  await s.audit({
    action: 'expenses.reader.on_requested',
    entityType: READER_SWITCH_ENTITY,
    entityId: request!.id,
  });
  return { approvalRequestId: approval.id };
}

/** Off, at once, by one person. Readings not yet done are dropped. */
export async function switchReaderOff(s: ScopedSession): Promise<{ abandoned: number }> {
  requireManage(s);
  const row = await settingsRow(s);
  if (!row?.enabled) throw new ConflictError('errors.expenses.readerAlreadyOff');
  await s.tx
    .update(billReaderSettings)
    .set({ enabled: false, disabledBy: s.actor.userId, disabledAt: clockNow() })
    .where(eq(billReaderSettings.orgId, s.actor.orgId));
  const abandoned = await abandonOpenReads(s);
  await s.audit({
    action: 'expenses.reader.off',
    entityType: READER_SWITCH_ENTITY,
    entityId: s.actor.orgId,
    before: { enabled: true },
    after: { enabled: false, abandoned },
  });
  return { abandoned };
}

export async function setCoordinateRetention(s: ScopedSession, days: number | null): Promise<void> {
  requireManage(s);
  if (days !== null && (!Number.isInteger(days) || days < 30 || days > 3650)) {
    throw new ValidationError('errors.expenses.badRetentionDays');
  }
  const before = (await settingsRow(s))?.coordinateRetentionDays ?? null;
  await s.tx
    .insert(billReaderSettings)
    .values({ orgId: s.actor.orgId, coordinateRetentionDays: days })
    .onConflictDoUpdate({
      target: billReaderSettings.orgId,
      set: { coordinateRetentionDays: days, updatedAt: clockNow() },
    });
  await s.audit({
    action: 'expenses.reader.retention',
    entityType: READER_SWITCH_ENTITY,
    entityId: s.actor.orgId,
    before: { days: before },
    after: { days },
  });
}

/**
 * Removes the coordinates of captures older than the company's period, where it set one. A claim
 * still being checked or approved keeps them. The capture says they were removed.
 */
export async function runCoordinatePurge(
  db: Database,
  options: { now?: () => Date } = {},
): Promise<{ removed: number; failures: SweepFailure[] }> {
  const now = options.now ?? clockNow;
  const orgs = await db
    .select({ orgId: billReaderSettings.orgId, days: billReaderSettings.coordinateRetentionDays })
    .from(billReaderSettings)
    .where(isNotNull(billReaderSettings.coordinateRetentionDays));
  let removed = 0;
  const failures: SweepFailure[] = [];
  // One company that fails does not keep the places of the others past their time.
  const purge = (orgId: string, days: number | null) =>
    withScope(db, systemActor(orgId), async (s) => {
      const due = and(
        eq(billCaptures.orgId, orgId),
        isNull(billCaptures.coordinatesRemovedAt),
        or(isNotNull(billCaptures.lat), isNotNull(billCaptures.photoLat)),
        lt(billCaptures.capturedAt, new Date(now().getTime() - days! * 86_400_000)),
        notExists(
          s.tx
            .select({ id: expenseClaims.id })
            .from(expenseClaims)
            .where(
              and(
                eq(expenseClaims.id, billCaptures.claimId),
                inArray(expenseClaims.status, ['submitted', 'verified']),
              ),
            ),
        ),
      );
      const place = { coordinatesRemovedAt: now(), photoLat: null, photoLng: null };
      const located = await s.tx
        .update(billCaptures)
        .set({ ...place, locationState: 'removed', lat: null, lng: null, accuracyM: null })
        .where(and(due, eq(billCaptures.locationState, 'recorded')))
        .returning({ id: billCaptures.id });
      const photoOnly = await s.tx
        .update(billCaptures)
        .set(place)
        .where(due)
        .returning({ id: billCaptures.id });
      const count = located.length + photoOnly.length;
      if (count > 0) {
        await s.audit({
          action: 'expenses.bill.places_removed',
          entityType: READER_SWITCH_ENTITY,
          entityId: orgId,
          metadata: { count, olderThanDays: days! },
        });
      }
      return count;
    });
  for (const { orgId, days } of orgs) {
    try {
      removed += await purge(orgId, days);
    } catch (error) {
      failures.push(sweepFailure(orgId, error));
    }
  }
  return { removed, failures };
}

// ── the second person's decision ─────────────────────────────────────────────────────────────────

async function decided(
  s: ScopedSession,
  requestId: string,
  status: 'approved' | 'rejected' | 'sent_back' | 'withdrawn',
  decidedBy: string | null,
) {
  const [row] = await s.tx
    .update(billReaderRequests)
    .set({ status, decidedBy, decidedAt: clockNow() })
    .where(and(eq(billReaderRequests.orgId, s.actor.orgId), eq(billReaderRequests.id, requestId)))
    .returning();
  if (!row) throw new ConflictError('errors.expenses.notFound');
  await s.audit({
    action: `expenses.reader.on_${status}`,
    entityType: READER_SWITCH_ENTITY,
    entityId: requestId,
  });
  return row;
}

export function registerReaderSwitchApproval(): void {
  defineApprovalEntity({
    entityType: READER_SWITCH_ENTITY,
    subject: 'none',
    noSubjectReason: 'Switching bill reading on is about no one person.',
    readPermission: p['expenses.reader.manage'],
    onApproved: async ({ session, trusted, request }) => {
      const approver = session.actor.userId!;
      const asked = await decided(trusted, request.entityId, 'approved', approver);
      const values = {
        enabled: true,
        enabledBy: asked.requestedBy,
        approvedBy: approver,
        enabledAt: clockNow(),
      };
      await trusted.tx
        .insert(billReaderSettings)
        .values({ orgId: trusted.actor.orgId, ...values })
        .onConflictDoUpdate({ target: billReaderSettings.orgId, set: values });
    },
    onRejected: async ({ session, trusted, request }) => {
      await decided(trusted, request.entityId, 'rejected', session.actor.userId);
    },
    onSentBack: async ({ session, trusted, request }) => {
      // Nothing waits "sent back": it ends here and is asked again.
      await decided(trusted, request.entityId, 'sent_back', session.actor.userId);
    },
    onResubmitted: async () => {
      throw new ValidationError('errors.expenses.readerAskAgain');
    },
    onWithdrawn: async ({ trusted, request }) => {
      await decided(trusted, request.entityId, 'withdrawn', null);
    },
  });
}
