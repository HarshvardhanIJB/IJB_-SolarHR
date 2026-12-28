import {
  documents,
  employments,
  orgs,
  people,
  reportDeliveries,
  reportSchedules,
  savedReports,
  users,
  type Database,
} from '@solarhr/db';
import { and, asc, desc, eq, inArray, isNull, lt, lte, ne, or } from '@solarhr/db/orm';
import {
  AccessDeniedError,
  businessDate,
  ConflictError,
  loadActor,
  NotFoundError,
  notify,
  systemActor,
  ValidationError,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  removeGeneratedDocument,
  requestDownload,
  storeDocument,
  type DocumentDeps,
} from '@solarhr/core/documents';
import { z } from 'zod';
import {
  AUDIT_DELIVERY,
  AUDIT_SCHEDULE,
  DELIVERY_DOCUMENT_TYPE,
  DELIVERY_KEEP_DAYS,
  DELIVERY_OWNER_TYPE,
  FILE_ACCESS,
} from '../constants';
import { delegated, rightsOf } from '../file-access';
import { fieldsUsed } from '../pure/query';
import { FREQUENCIES, nextRun, type Recurrence } from '../pure/schedule';
import { reportNotDelivered, reportOwnerGone, reportReady } from './events';
import {
  BUILT_FORMATS,
  builtBytes,
  builtFileName,
  MEDIA_TYPES,
  shortWords,
  type BuiltFormat,
  type Sheet,
} from './files';
import { staffHolding } from './people';
import { FILE_ROWS, orgZone, planFor, ReportTimeoutError, runDataset } from './run';
import { need, queryOf, userOf, visibleReport } from './saved';

/*
 * Scheduled reports (WP-61a). A schedule belongs to the person who made it, and only they are sent
 * anything: the run uses their rights as they are at that moment, so nothing reaches anyone who
 * could not open it. When they may no longer read it, or have left, nothing is delivered and the
 * schedule pauses, with words to them or to an administrator.
 */

export const scheduleSchema = z
  .object({
    frequency: z.enum(FREQUENCIES),
    at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    weekDay: z.number().int().min(1).max(7).optional(),
    monthDay: z.number().int().min(1).max(31).optional(),
    format: z.enum(BUILT_FORMATS),
  })
  .refine((v) => v.frequency !== 'weekly' || v.weekDay !== undefined)
  .refine((v) => v.frequency !== 'monthly' || v.monthDay !== undefined);
export type ScheduleInput = z.infer<typeof scheduleSchema>;

export const PAUSE_REASONS = ['noAccess', 'reportGone', 'hiddenColumn', 'ownerGone'] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];
export type DeliveryError = PauseReason | 'timeout' | 'failed';

type ScheduleRow = typeof reportSchedules.$inferSelect;

const ruleOf = (row: {
  frequency: string;
  atTime: string;
  weekDay: number | null;
  monthDay: number | null;
}): Recurrence => ({
  frequency: row.frequency as Recurrence['frequency'],
  at: row.atTime,
  weekDay: row.weekDay,
  monthDay: row.monthDay,
});

const values = (input: ScheduleInput) => ({
  frequency: input.frequency,
  atTime: input.at,
  weekDay: input.frequency === 'weekly' ? input.weekDay! : null,
  monthDay: input.frequency === 'monthly' ? input.monthDay! : null,
  format: input.format,
});

function mayHave(s: ScopedSession): void {
  need(s, 'reports.schedule.manage');
  need(s, 'reports.report.export');
}

export interface ScheduleView {
  id: string;
  reportId: string | null;
  reportName: string;
  frequency: Recurrence['frequency'];
  at: string;
  weekDay: number | null;
  monthDay: number | null;
  format: BuiltFormat;
  status: 'active' | 'paused';
  pausedReason: PauseReason | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
}

/** The person's own schedules. Nobody lists another's. */
export async function listSchedules(
  s: ScopedSession,
  input: { reportId?: string | undefined } = {},
): Promise<ScheduleView[]> {
  mayHave(s);
  const rows = await s.tx
    .select({ row: reportSchedules, name: savedReports.name })
    .from(reportSchedules)
    .leftJoin(savedReports, eq(savedReports.id, reportSchedules.reportId))
    .where(
      and(
        eq(reportSchedules.orgId, s.actor.orgId),
        eq(reportSchedules.ownerId, userOf(s)),
        input.reportId ? eq(reportSchedules.reportId, input.reportId) : undefined,
      ),
    )
    .orderBy(desc(reportSchedules.createdAt))
    .limit(100);
  return rows.map(({ row, name }) => ({
    id: row.id,
    reportId: row.reportId,
    reportName: name ?? '',
    frequency: row.frequency as Recurrence['frequency'],
    at: row.atTime,
    weekDay: row.weekDay,
    monthDay: row.monthDay,
    format: row.format as BuiltFormat,
    status: row.status as ScheduleView['status'],
    pausedReason: row.pausedReason as PauseReason | null,
    nextRunAt: row.status === 'active' ? row.nextRunAt.toISOString() : null,
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
  }));
}

/** The report must run for its owner today, or there is nothing to schedule. */
async function runnable(s: ScopedSession, reportId: string): Promise<void> {
  const { row, dataset } = await visibleReport(s, reportId);
  planFor(s, dataset, queryOf(row));
}

export async function createSchedule(
  s: ScopedSession,
  input: ScheduleInput & { reportId: string },
  options: { now?: Date } = {},
): Promise<{ id: string }> {
  mayHave(s);
  await runnable(s, input.reportId);
  const data = values(scheduleSchema.parse(input));
  const [row] = await s.tx
    .insert(reportSchedules)
    .values({
      orgId: s.actor.orgId,
      ownerId: userOf(s),
      reportId: input.reportId,
      ...data,
      nextRunAt: nextRun(ruleOf(data), await orgZone(s), options.now ?? new Date()),
    })
    .returning({ id: reportSchedules.id });
  await s.audit({
    action: 'reports.schedule.created',
    entityType: AUDIT_SCHEDULE,
    entityId: row!.id,
    metadata: { reportId: input.reportId, ...data },
  });
  return { id: row!.id };
}

async function ownSchedule(s: ScopedSession, id: string): Promise<ScheduleRow> {
  const [row] = await s.tx
    .select()
    .from(reportSchedules)
    .where(
      and(
        eq(reportSchedules.orgId, s.actor.orgId),
        eq(reportSchedules.ownerId, userOf(s)),
        eq(reportSchedules.id, id),
      ),
    )
    .for('update');
  if (!row) throw new NotFoundError();
  return row;
}

export async function updateSchedule(
  s: ScopedSession,
  input: ScheduleInput & { id: string },
  options: { now?: Date } = {},
): Promise<void> {
  mayHave(s);
  const row = await ownSchedule(s, input.id);
  const data = values(scheduleSchema.parse(input));
  await s.tx
    .update(reportSchedules)
    .set({ ...data, nextRunAt: nextRun(ruleOf(data), await orgZone(s), options.now ?? new Date()) })
    .where(eq(reportSchedules.id, row.id));
  await s.audit({
    action: 'reports.schedule.changed',
    entityType: AUDIT_SCHEDULE,
    entityId: row.id,
    metadata: { reportId: row.reportId, ...data },
  });
}

/** Pauses a schedule, or starts it again from its next time. */
export async function setScheduleStatus(
  s: ScopedSession,
  input: { id: string; status: 'active' | 'paused' },
  options: { now?: Date } = {},
): Promise<void> {
  mayHave(s);
  const row = await ownSchedule(s, input.id);
  if (input.status === 'active') {
    if (!row.reportId) throw new ConflictError('errors.reports.gone');
    await runnable(s, row.reportId);
  }
  await s.tx
    .update(reportSchedules)
    .set({
      status: input.status,
      pausedReason: null,
      ...(input.status === 'active'
        ? { nextRunAt: nextRun(ruleOf(row), await orgZone(s), options.now ?? new Date()) }
        : {}),
    })
    .where(eq(reportSchedules.id, row.id));
  await s.audit({
    action: `reports.schedule.${input.status === 'active' ? 'resumed' : 'paused'}`,
    entityType: AUDIT_SCHEDULE,
    entityId: row.id,
    metadata: { reportId: row.reportId },
  });
}

export async function removeSchedule(s: ScopedSession, id: string): Promise<void> {
  mayHave(s);
  const row = await ownSchedule(s, id);
  await s.tx.delete(reportSchedules).where(eq(reportSchedules.id, row.id));
  await s.audit({
    action: 'reports.schedule.removed',
    entityType: AUDIT_SCHEDULE,
    entityId: row.id,
    metadata: { reportId: row.reportId },
  });
}

export interface DeliveryView {
  id: string;
  reportId: string;
  reportName: string;
  status: 'ready' | 'failed' | 'expired';
  format: BuiltFormat;
  rows: number | null;
  truncated: boolean;
  errorCode: DeliveryError | null;
  ranAt: string;
  /** There is a file to take. */
  hasFile: boolean;
}

export async function listDeliveries(
  s: ScopedSession,
  input: { reportId?: string | undefined } = {},
  options: { now?: Date } = {},
): Promise<DeliveryView[]> {
  mayHave(s);
  const now = options.now ?? new Date();
  const rows = await s.tx
    .select()
    .from(reportDeliveries)
    .where(
      and(
        eq(reportDeliveries.orgId, s.actor.orgId),
        eq(reportDeliveries.ownerId, userOf(s)),
        input.reportId ? eq(reportDeliveries.reportId, input.reportId) : undefined,
      ),
    )
    .orderBy(desc(reportDeliveries.ranAt))
    .limit(30);
  return rows.map((r) => {
    const expired = r.expiresAt !== null && r.expiresAt <= now;
    return {
      id: r.id,
      reportId: r.reportId,
      reportName: r.reportName,
      status: expired ? 'expired' : (r.status as DeliveryView['status']),
      format: r.format as BuiltFormat,
      rows: r.rowCount,
      truncated: r.truncated,
      errorCode: r.errorCode as DeliveryError | null,
      ranAt: r.ranAt.toISOString(),
      hasFile: !expired && r.documentId !== null && r.status !== 'expired',
    };
  });
}

/**
 * A short-lived link to a delivered file, for its owner and nobody else. Refused once it has
 * expired, when the report is no longer theirs to open, or when their rights have changed since it
 * was made.
 */
export async function downloadDelivery(
  s: ScopedSession,
  input: { id: string },
  options: { now?: Date; deps?: DocumentDeps } = {},
): Promise<{ url: string; fileName: string }> {
  need(s, 'reports.report.export');
  const [row] = await s.tx
    .select()
    .from(reportDeliveries)
    .where(
      and(
        eq(reportDeliveries.orgId, s.actor.orgId),
        eq(reportDeliveries.ownerId, userOf(s)),
        eq(reportDeliveries.id, input.id),
      ),
    );
  if (!row) throw new NotFoundError();
  const { dataset } = await visibleReport(s, row.reportId);
  if (row.status === 'expired' || (row.expiresAt && row.expiresAt <= (options.now ?? new Date())))
    throw new ConflictError('errors.reports.expired');
  if (!row.documentId) throw new ConflictError('errors.reports.notReady');
  // A run that timed out made a file with no rows in it, which says so: nothing to protect.
  if (row.rights !== null && row.rights !== (await rightsOf(s, dataset)))
    throw new ConflictError('errors.reports.rightsChanged');
  const access = delegated(s, [FILE_ACCESS, 'documents.document.read', 'documents.sensitive.read']);
  const link = await requestDownload(access, row.documentId, {}, options.deps ?? {});
  await s.audit({
    action: 'reports.delivery.downloaded',
    entityType: AUDIT_DELIVERY,
    entityId: row.id,
    metadata: { reportId: row.reportId, rows: row.rowCount },
  });
  return { url: link.url, fileName: link.fileName };
}

// ── the worker's pass ────────────────────────────────────────────────────────────────────────────

export interface ScheduleSweepOptions {
  now?: Date;
  deps?: DocumentDeps;
  /** Only these schedules (the demo's own, and tests). */
  scheduleIds?: readonly string[];
  rowLimit?: number;
  timeoutMs?: number;
}

export interface ScheduleSweepResult {
  delivered: number;
  failed: number;
  expired: number;
}

const STALE_CLAIM_MS = 15 * 60_000;

const OWN_FILES = [
  FILE_ACCESS,
  'documents.document.read',
  'documents.sensitive.read',
  'documents.document.delete',
] as const;

/** Removes every delivered file no live delivery points at: expired, or left by a stopped worker. */
async function removeLeftFiles(db: Database, deps: DocumentDeps): Promise<void> {
  const left = await db
    .select({ documentId: documents.id, orgId: documents.orgId, createdAt: documents.createdAt })
    .from(documents)
    .leftJoin(reportDeliveries, eq(reportDeliveries.documentId, documents.id))
    .where(
      and(
        eq(documents.ownerEntityType, DELIVERY_OWNER_TYPE),
        ne(documents.status, 'purged'),
        or(
          eq(reportDeliveries.status, 'expired'),
          // Never recorded: but a file just stored is about to be.
          and(
            isNull(reportDeliveries.id),
            lt(documents.createdAt, new Date(Date.now() - STALE_CLAIM_MS)),
          ),
        ),
      ),
    )
    .limit(200);
  for (const file of left) {
    try {
      await withScope(db, systemActor(file.orgId), async (s) => {
        await removeGeneratedDocument(
          delegated(s, OWN_FILES),
          { documentId: file.documentId, reason: 'Report file no longer kept' },
          deps,
        );
        await s.audit({
          action: 'reports.delivery.removed',
          entityType: AUDIT_DELIVERY,
          entityId: file.documentId,
          metadata: {},
        });
      });
    } catch {
      // Tried again next pass; one file must not hold up everybody's.
    }
  }
}

/** A person with a login who has no job left: every employment of theirs has ended. */
async function hasLeft(db: Database, orgId: string, userId: string, today: string) {
  const rows = await db
    .select({ end: employments.endDate })
    .from(people)
    .innerJoin(employments, eq(employments.personId, people.id))
    .where(and(eq(people.orgId, orgId), eq(people.userId, userId)));
  return rows.length > 0 && rows.every((r) => r.end !== null && r.end < today);
}

interface Due {
  row: ScheduleRow;
  timezone: string;
}

const REASON_WORDS: Record<Exclude<DeliveryError, 'ownerGone'>, string> = {
  noAccess: 'You may no longer read what it lists. The schedule is paused.',
  reportGone: 'The report was removed or is no longer shared with you. The schedule is paused.',
  hiddenColumn: 'It filters or groups on a column you may no longer see. The schedule is paused.',
  timeout: 'It took too long and was stopped, so there are no rows. It will run again next time.',
  failed: 'Something went wrong while making it. It will run again next time.',
};

const stillMine = (id: string, claimedAt: Date) =>
  and(eq(reportSchedules.id, id), eq(reportSchedules.claimedAt, claimedAt));

/** Which of the refusals that pause a schedule an error is, if any. */
function pauseFor(error: unknown): Exclude<PauseReason, 'ownerGone'> | null {
  if (error instanceof NotFoundError) return 'reportGone';
  if (error instanceof AccessDeniedError) {
    return error.code === 'errors.reports.hiddenColumn' ? 'hiddenColumn' : 'noAccess';
  }
  // A column that no longer exists in the dataset: it will not run until it is changed.
  if (error instanceof ValidationError && error.code === 'errors.reports.unknownColumn')
    return 'reportGone';
  return null;
}

/** The next time and the release of the claim, or a pause. */
const after = (due: Due, now: Date, pause: PauseReason | null) => ({
  lastRunAt: now,
  claimedAt: null,
  ...(pause
    ? { status: 'paused' as const, pausedReason: pause }
    : { nextRunAt: nextRun(ruleOf(due.row), due.timezone, now) }),
});

/** The owner is gone: nothing is made, the schedule pauses and an administrator is told. */
async function orphaned(db: Database, due: Due, name: string, now: Date, today: string) {
  const { row } = due;
  await withScope(db, systemActor(row.orgId), async (s) => {
    const released = await s.tx
      .update(reportSchedules)
      .set(after(due, now, 'ownerGone'))
      .where(stillMine(row.id, now))
      .returning({ id: reportSchedules.id });
    if (released.length === 0) return;
    await s.tx.insert(reportDeliveries).values({
      orgId: row.orgId,
      ownerId: row.ownerId,
      scheduleId: row.id,
      reportId: row.reportId ?? row.id,
      reportName: name,
      status: 'failed',
      format: row.format,
      errorCode: 'ownerGone',
      ranAt: now,
    });
    const [owner] = await s.tx
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, row.ownerId));
    const admins = await staffHolding(s.tx, row.orgId, 'core.user.manage', today);
    await notify(s, {
      event: reportOwnerGone,
      recipients: [...new Set(admins.map((a) => a.id))],
      vars: { reportName: name, ownerName: owner?.name ?? 'The owner' },
      link: { path: '/staff/reports' },
    });
    await s.audit({
      action: 'reports.delivery.refused',
      entityType: AUDIT_DELIVERY,
      entityId: row.id,
      metadata: { reportId: row.reportId, ownerId: row.ownerId, reason: 'ownerGone' },
    });
  });
}

interface Made {
  sheet: Sheet;
  bytes: Buffer;
  today: string;
  rows: number;
  truncated: boolean;
  rights: string | null;
  columns: string[];
  dataset: string | null;
}

const TIMED_OUT = 'This report took too long and was stopped: there are no rows in this file.';

async function make(
  db: Database,
  actor: Actor,
  due: Due,
  name: string,
  options: ScheduleSweepOptions,
  now: Date,
): Promise<Made> {
  const { row } = due;
  return withScope(db, actor, async (s) => {
    mayHave(s);
    if (!row.reportId) throw new NotFoundError();
    const { row: saved, dataset } = await visibleReport(s, row.reportId, now);
    const result = await runDataset(
      s,
      { datasetId: dataset.id, query: queryOf(saved) },
      {
        now,
        reportId: saved.id,
        rowLimit: options.rowLimit ?? FILE_ROWS,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      },
    );
    const sheet: Sheet = {
      title: name,
      columns: result.columns,
      rows: result.rows,
      notice: shortWords(result.truncated, result.rows.length),
    };
    return {
      sheet,
      bytes: await builtBytes(s, row.format as BuiltFormat, sheet),
      today: result.today,
      rows: result.rows.length,
      truncated: result.truncated !== null,
      rights: await rightsOf(s, dataset),
      columns: [...fieldsUsed(result.query)],
      dataset: dataset.id,
    };
  });
}

/** Stores the file, records the delivery and tells the owner, all as the owner. */
async function deliver(
  db: Database,
  actor: Actor,
  due: Due,
  name: string,
  made: Made,
  errorCode: 'timeout' | null,
  deps: DocumentDeps,
  now: Date,
): Promise<void> {
  const { row } = due;
  const format = row.format as BuiltFormat;
  const documentId = await withScope(db, actor, async (s) => {
    const stored = await storeDocument(
      delegated(s, [FILE_ACCESS, 'documents.document.upload', 'documents.sensitive.read']),
      {
        typeKey: DELIVERY_DOCUMENT_TYPE,
        ownerEntityType: DELIVERY_OWNER_TYPE,
        ownerEntityId: row.id,
        title: name,
        fileName: builtFileName(name, made.today, format),
        mediaType: MEDIA_TYPES[format],
        bytes: made.bytes,
        source: 'generated',
      },
      deps,
    );
    return stored.document.id;
  });
  try {
    await withScope(db, actor, async (s) => {
      const released = await s.tx
        .update(reportSchedules)
        .set(after(due, now, null))
        .where(stillMine(row.id, now))
        .returning({ id: reportSchedules.id });
      if (released.length === 0) throw new ConflictError('errors.reports.superseded');
      const [delivery] = await s.tx
        .insert(reportDeliveries)
        .values({
          orgId: row.orgId,
          ownerId: row.ownerId,
          scheduleId: row.id,
          reportId: row.reportId!,
          reportName: name,
          status: errorCode ? 'failed' : 'ready',
          format,
          rowCount: made.rows,
          truncated: made.truncated,
          errorCode,
          rights: made.rights,
          documentId,
          ranAt: now,
          expiresAt: new Date(now.getTime() + DELIVERY_KEEP_DAYS * 86_400_000),
        })
        .returning({ id: reportDeliveries.id });
      const count = made.rows.toLocaleString('en-IN');
      await notify(s, {
        event: errorCode ? reportNotDelivered : reportReady,
        recipients: [row.ownerId],
        vars: errorCode
          ? { reportName: name, reason: REASON_WORDS.timeout }
          : {
              reportName: name,
              detail: [
                made.truncated
                  ? `Not the whole report: the file says what is missing and holds ${count} rows.`
                  : `${count} ${made.rows === 1 ? 'row' : 'rows'}.`,
                `It can be downloaded for ${DELIVERY_KEEP_DAYS} days.`,
              ].join(' '),
            },
        link: { path: `/staff/reports/saved/${row.reportId}` },
      });
      await s.audit({
        action: 'reports.delivery',
        entityType: AUDIT_DELIVERY,
        entityId: delivery!.id,
        metadata: {
          reportId: row.reportId,
          scheduleId: row.id,
          ownerId: row.ownerId,
          dataset: made.dataset,
          format,
          columns: made.columns,
          rows: made.rows,
          truncated: made.truncated,
          timedOut: errorCode === 'timeout',
        },
      });
    });
  } catch (error) {
    // Nothing points at the file: a later pass removes it.
    if (error instanceof ConflictError) return;
    throw error;
  }
}

/** A run that produced no file: recorded, the owner told, and paused when it cannot work again. */
async function refuse(
  db: Database,
  actor: Actor,
  due: Due,
  name: string,
  code: Exclude<DeliveryError, 'ownerGone'>,
  pause: PauseReason | null,
  now: Date,
): Promise<void> {
  const { row } = due;
  // The system writes this one: the owner may have lost the very rights a session would ask for.
  await withScope(db, systemActor(row.orgId), async (s) => {
    const released = await s.tx
      .update(reportSchedules)
      .set(after(due, now, pause))
      .where(stillMine(row.id, now))
      .returning({ id: reportSchedules.id });
    if (released.length === 0) return;
    await s.tx.insert(reportDeliveries).values({
      orgId: row.orgId,
      ownerId: row.ownerId,
      scheduleId: row.id,
      reportId: row.reportId ?? row.id,
      reportName: name,
      status: 'failed',
      format: row.format,
      errorCode: code,
      ranAt: now,
    });
    await notify(s, {
      event: reportNotDelivered,
      recipients: [actor.userId!],
      vars: { reportName: name, reason: REASON_WORDS[code] },
      link: { path: '/staff/reports' },
    });
    await s.audit({
      action: 'reports.delivery.refused',
      entityType: AUDIT_DELIVERY,
      entityId: row.id,
      metadata: { reportId: row.reportId, ownerId: row.ownerId, reason: code },
    });
  });
}

async function runOne(
  db: Database,
  due: Due,
  options: ScheduleSweepOptions,
  now: Date,
): Promise<boolean> {
  const { row, timezone } = due;
  const today = businessDate(timezone, now);
  const [saved] = row.reportId
    ? await db
        .select({ name: savedReports.name })
        .from(savedReports)
        .where(and(eq(savedReports.orgId, row.orgId), eq(savedReports.id, row.reportId)))
    : [];
  const name = saved?.name ?? 'A removed report';
  const actor = await loadActor(db, { orgId: row.orgId, userId: row.ownerId, on: today });
  if (!actor.active || (await hasLeft(db, row.orgId, row.ownerId, today))) {
    await orphaned(db, due, name, now, today);
    return false;
  }
  let made: Made;
  let errorCode: 'timeout' | null = null;
  try {
    made = await make(db, actor, due, name, options, now);
  } catch (error) {
    if (!(error instanceof ReportTimeoutError)) {
      const pause = pauseFor(error);
      await refuse(db, actor, due, name, pause ?? 'failed', pause, now);
      return false;
    }
    // Never a short file that looks whole: one line that says there is nothing in it.
    errorCode = 'timeout';
    const sheet: Sheet = {
      title: name,
      columns: [{ key: 'note', label: 'Note', type: 'text' }],
      rows: [],
      notice: TIMED_OUT,
    };
    made = {
      sheet,
      bytes: await withScope(db, actor, (s) => builtBytes(s, row.format as BuiltFormat, sheet)),
      today,
      rows: 0,
      truncated: true,
      rights: null,
      columns: [],
      dataset: null,
    };
  }
  try {
    await deliver(db, actor, due, name, made, errorCode, options.deps ?? {}, now);
  } catch {
    await refuse(db, actor, due, name, 'failed', null, now);
    return false;
  }
  return errorCode === null;
}

/** The worker's pass: removes files no longer kept, then delivers what is due. Safe to repeat. */
export async function runScheduleSweep(
  db: Database,
  options: ScheduleSweepOptions = {},
): Promise<ScheduleSweepResult> {
  const now = options.now ?? new Date();
  const result: ScheduleSweepResult = { delivered: 0, failed: 0, expired: 0 };

  const old = await db
    .update(reportDeliveries)
    .set({ status: 'expired' })
    .where(
      and(
        inArray(reportDeliveries.status, ['ready', 'failed']),
        lte(reportDeliveries.expiresAt, now),
      ),
    )
    .returning({ id: reportDeliveries.id });
  result.expired = old.length;
  await removeLeftFiles(db, options.deps ?? {});

  // A worker that stopped half way leaves a claim behind: it is taken again.
  await db
    .update(reportSchedules)
    .set({ claimedAt: null })
    .where(lt(reportSchedules.claimedAt, new Date(now.getTime() - STALE_CLAIM_MS)));

  const due = await db
    .select({ row: reportSchedules, timezone: orgs.timezone })
    .from(reportSchedules)
    .innerJoin(orgs, eq(orgs.id, reportSchedules.orgId))
    .where(
      and(
        eq(reportSchedules.status, 'active'),
        lte(reportSchedules.nextRunAt, now),
        isNull(reportSchedules.claimedAt),
        options.scheduleIds ? inArray(reportSchedules.id, [...options.scheduleIds]) : undefined,
      ),
    )
    .orderBy(asc(reportSchedules.nextRunAt))
    .limit(20);
  for (const item of due) {
    const claimed = await db
      .update(reportSchedules)
      .set({ claimedAt: now })
      .where(
        and(
          eq(reportSchedules.id, item.row.id),
          eq(reportSchedules.status, 'active'),
          isNull(reportSchedules.claimedAt),
          lte(reportSchedules.nextRunAt, now),
        ),
      )
      .returning({ id: reportSchedules.id });
    if (claimed.length === 0) continue;
    try {
      if (await runOne(db, item, options, now)) result.delivered += 1;
      else result.failed += 1;
    } catch {
      // Left claimed; taken again once the claim is stale. One schedule must not stop the rest.
      result.failed += 1;
    }
  }
  return result;
}
