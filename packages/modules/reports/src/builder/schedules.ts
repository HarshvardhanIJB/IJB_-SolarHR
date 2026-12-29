import {
  documents,
  employments,
  orgs,
  people,
  reportDeliveries,
  reportSchedules,
  users,
  type Database,
} from '@solarhr/db';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, lte, ne, or } from '@solarhr/db/orm';
import {
  AccessDeniedError,
  businessDate,
  ConflictError,
  DomainError,
  getFieldCipher,
  loadActor,
  NotFoundError,
  notify,
  ScopedSession,
  SensitiveContentError,
  systemActor,
  ValidationError,
  withScope,
  type Actor,
  type NotificationEvent,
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
import { dueSlots, FREQUENCIES, nextRun, type Recurrence } from '../pure/schedule';
import { reportNotDelivered, reportOwnerGone, reportReady } from './events';
import {
  BUILT_FORMATS,
  builtBytes,
  builtFileName,
  MEDIA_TYPES,
  shortNotice,
  type BuiltFormat,
  type Sheet,
} from './files';
import { staffHolding } from './people';
import { FILE_ROWS, orgZone, periodOf, planFor, ReportTimeoutError, runDataset } from './run';
import { listSaved, need, queryOf, todayOf, userOf, visibleReport } from './saved';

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

/** Why a schedule stops itself: it cannot work again until somebody changes something. */
export const PAUSE_REASONS = [
  'noAccess',
  'reportGone',
  'hiddenColumn',
  'ownerGone',
  'columnGone',
  'period',
  'tooMany',
  'definition',
] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];
export type DeliveryError = PauseReason | 'timeout' | 'failed' | 'missed' | 'missedMore';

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

/** What each schedule's report was called at its latest delivery of a file. */
async function lastNames(
  ex: Pick<Database, 'select'>,
  scheduleIds: readonly string[],
): Promise<Map<string, string>> {
  if (scheduleIds.length === 0) return new Map();
  const rows = await ex
    .select({ id: reportDeliveries.scheduleId, name: reportDeliveries.reportName })
    .from(reportDeliveries)
    .where(
      and(
        inArray(reportDeliveries.scheduleId, [...scheduleIds]),
        isNotNull(reportDeliveries.documentId),
      ),
    )
    .orderBy(asc(reportDeliveries.ranAt));
  return new Map(rows.map((r) => [r.id!, r.name]));
}

/** The person's own schedules. Nobody lists another's. */
export async function listSchedules(
  s: ScopedSession,
  input: { reportId?: string | undefined } = {},
): Promise<ScheduleView[]> {
  mayHave(s);
  // A report's name is told only while the person can still open it: it may have been renamed
  // since it was taken back from them.
  const open = new Map((await listSaved(s)).map((r) => [r.id, r.name]));
  const rows = await s.tx
    .select()
    .from(reportSchedules)
    .where(
      and(
        eq(reportSchedules.orgId, s.actor.orgId),
        eq(reportSchedules.ownerId, userOf(s)),
        input.reportId ? eq(reportSchedules.reportId, input.reportId) : undefined,
      ),
    )
    .orderBy(desc(reportSchedules.createdAt))
    .limit(100);
  const last = await lastNames(
    s.tx,
    rows.map((r) => r.id),
  );
  return rows.map((row) => ({
    id: row.id,
    reportId: row.reportId,
    reportName: (row.reportId && open.get(row.reportId)) || last.get(row.id) || '',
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
  periodOf(dataset, planFor(s, dataset, queryOf(row)).query, await todayOf(s));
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
  /** It made a file, and its report was removed or is no longer shared with the person. */
  outOfReach: boolean;
}

/** The most deliveries with a file, and the most without one, a list holds. */
export const DELIVERIES_LISTED = 30;

export async function listDeliveries(
  s: ScopedSession,
  input: { reportId?: string | undefined } = {},
  options: { now?: Date } = {},
): Promise<DeliveryView[]> {
  mayHave(s);
  const now = options.now ?? new Date();
  // A file is offered only for a report the person can still open.
  const open = new Set((await listSaved(s)).map((r) => r.id));
  const page = (withFile: boolean) =>
    s.tx
      .select()
      .from(reportDeliveries)
      .where(
        and(
          eq(reportDeliveries.orgId, s.actor.orgId),
          eq(reportDeliveries.ownerId, userOf(s)),
          input.reportId ? eq(reportDeliveries.reportId, input.reportId) : undefined,
          withFile ? isNotNull(reportDeliveries.documentId) : isNull(reportDeliveries.documentId),
        ),
      )
      .orderBy(desc(reportDeliveries.ranAt))
      .limit(DELIVERIES_LISTED);
  // Listed apart, so that a run of failures or missed times never pushes a file off the list.
  const rows = [...(await page(true)), ...(await page(false))].sort(
    (a, b) => b.ranAt.getTime() - a.ranAt.getTime(),
  );
  return rows.map((r) => {
    const expired = r.expiresAt !== null && r.expiresAt <= now;
    const out = r.documentId !== null && !open.has(r.reportId);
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
      hasFile: !expired && !out && r.documentId !== null && r.status !== 'expired',
      outOfReach: out,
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
  /** Where a failure is written: ids and the error's name or code, never anything from a report. */
  log?: (line: string) => void;
}

export interface ScheduleSweepResult {
  delivered: number;
  failed: number;
  expired: number;
  /** Files past their days that could not be removed; tried again next pass. */
  removalFailed: number;
}

/** The code or the name of an error: a message can carry values from a report. */
function errorLabel(error: unknown): string {
  const e = error as { code?: unknown; name?: unknown; cause?: { code?: unknown } } | undefined;
  return String(e?.cause?.code ?? e?.code ?? e?.name ?? 'unknown');
}

/** The first place in the product's own code an error passed: a file and line, no words. */
function errorPlace(error: unknown): string {
  for (let e = error as Error | undefined; e; e = e.cause as Error | undefined) {
    const found = /\/(packages|apps)\/([^\s()]+?):(\d+):\d+/.exec(
      String(e.stack ?? '')
        .split('\n')
        .filter((line) => line.startsWith('    at ') && !line.includes('node_modules'))
        .join('\n'),
    );
    if (found) return `${found[1]}/${found[2]}:${found[3]}`;
  }
  return 'unknown';
}

function logFailure(
  options: ScheduleSweepOptions,
  what: string,
  ids: Record<string, string>,
  error: unknown,
): void {
  const where = Object.entries(ids)
    .map(([key, value]) => `${key}=${value}`)
    .join(' ');
  (options.log ?? console.warn)(
    `[reports] ${what} failed ${where} error=${errorLabel(error)} at=${errorPlace(error)}`,
  );
}

const STALE_CLAIM_MS = 15 * 60_000;

const OWN_FILES = [
  FILE_ACCESS,
  'documents.document.read',
  'documents.sensitive.read',
  'documents.document.delete',
] as const;

/** Removes every delivered file no live delivery points at: expired, or left by a stopped worker. */
async function removeLeftFiles(
  db: Database,
  options: ScheduleSweepOptions,
  result: ScheduleSweepResult,
): Promise<void> {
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
    // Oldest first: the longest overdue are not passed over.
    .orderBy(asc(documents.createdAt))
    .limit(200);
  for (const file of left) {
    try {
      await withScope(db, systemActor(file.orgId), async (s) => {
        await removeGeneratedDocument(
          delegated(s, OWN_FILES),
          { documentId: file.documentId, reason: 'Report file no longer kept' },
          options.deps ?? {},
        );
        await s.audit({
          action: 'reports.delivery.removed',
          entityType: AUDIT_DELIVERY,
          entityId: file.documentId,
          metadata: {},
        });
      });
    } catch (error) {
      // Tried again next pass; one file must not hold up everybody's.
      result.removalFailed += 1;
      logFailure(options, 'removing a file', { org: file.orgId, document: file.documentId }, error);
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

const REASON_WORDS: Record<
  Exclude<DeliveryError, 'ownerGone' | 'missed' | 'missedMore'>,
  string
> = {
  noAccess: 'You may no longer read what it lists. The schedule is paused.',
  reportGone: 'The report was removed or is no longer shared with you. The schedule is paused.',
  hiddenColumn: 'It filters or groups on a column you may no longer see. The schedule is paused.',
  columnGone: 'It uses a column that no longer exists. The schedule is paused.',
  period: 'Its range of dates is not one these records can be read for. The schedule is paused.',
  tooMany: 'There are more records than can be listed for one day. The schedule is paused.',
  definition: 'The report can no longer be read as it was saved. The schedule is paused.',
  timeout: 'It took too long and was stopped, so there are no rows. It will run again next time.',
  failed: 'Something went wrong while making it. It will run again next time.',
};

/** What a message says instead of a name the notification guard will not carry. */
const NEUTRAL_REPORT = 'Your scheduled report';

/** The message could not be sent for now, so nothing is recorded: the run is tried again. */
class MessageNotSent extends Error {
  constructor(cause: unknown) {
    super('A message about a run could not be sent', { cause });
    this.name = 'MessageNotSent';
  }
}

interface Message {
  event: NotificationEvent;
  recipients: string[];
  vars: Record<string, string>;
  /** What to say instead, in turn, when the notification guard refuses the words. */
  instead: Record<string, string>[];
  path: string;
}

/**
 * Sends one message inside the transaction that records the run, under a savepoint, so that the two
 * stand or fall together. A report's name is free text and the guard refuses some ("Salary register
 * 2026" reads as a figure): the message then goes with other words, and the screen keeps the name.
 * A passing fault (the database, say) undoes the record too, and the run is tried again. A message
 * that could never be sent does not hold the record back.
 */
async function tell(
  s: ScopedSession,
  due: Due,
  message: Message,
  options: ScheduleSweepOptions,
): Promise<void> {
  const ids = { schedule: due.row.id, org: due.row.orgId };
  const send = (vars: Record<string, string>) =>
    s.tx.transaction((inner) =>
      notify(new ScopedSession(inner, s.actor, getFieldCipher()), {
        event: message.event,
        recipients: message.recipients,
        vars: { ...message.vars, ...vars },
        link: { path: message.path },
      }),
    );
  try {
    for (const words of [{}, ...message.instead]) {
      try {
        await send(words);
        return;
      } catch (error) {
        if (!(error instanceof SensitiveContentError)) throw error;
      }
    }
    logFailure(options, 'telling about a run', ids, new SensitiveContentError('message'));
  } catch (error) {
    if (error instanceof DomainError) {
      logFailure(options, 'telling about a run', ids, error);
      return;
    }
    throw new MessageNotSent(error);
  }
}

const stillMine = (id: string, claimedAt: Date) =>
  and(eq(reportSchedules.id, id), eq(reportSchedules.claimedAt, claimedAt));

/** Which of the refusals that pause a schedule an error from making the file is, if any. */
function pauseFor(error: unknown): Exclude<PauseReason, 'ownerGone'> | null {
  if (error instanceof NotFoundError) return 'reportGone';
  if (error instanceof AccessDeniedError) {
    return error.code === 'errors.reports.hiddenColumn' ? 'hiddenColumn' : 'noAccess';
  }
  if (!(error instanceof ValidationError)) return null;
  // Each of these is the same next time, until the report is changed.
  const causes: Record<string, Exclude<PauseReason, 'ownerGone'>> = {
    'errors.reports.unknownColumn': 'columnGone',
    'errors.reports.period': 'period',
    'errors.reports.tooMany': 'tooMany',
    'errors.reports.filter': 'definition',
    'errors.reports.definition': 'definition',
  };
  return causes[error.code] ?? null;
}

/**
 * Releases the claim and moves the schedule on, or pauses it. False when the claim is no longer
 * ours. A schedule its owner changed while the run was going keeps the time they chose.
 */
async function release(
  s: ScopedSession,
  due: Due,
  now: Date,
  pause: PauseReason | null,
): Promise<boolean> {
  const { row } = due;
  const released = await s.tx
    .update(reportSchedules)
    .set({ lastRunAt: now, claimedAt: null })
    .where(stillMine(row.id, now))
    .returning({ id: reportSchedules.id });
  if (released.length === 0) return false;
  await s.tx
    .update(reportSchedules)
    .set(
      pause
        ? { status: 'paused', pausedReason: pause }
        : { nextRunAt: nextRun(ruleOf(row), due.timezone, now) },
    )
    .where(and(eq(reportSchedules.id, row.id), eq(reportSchedules.nextRunAt, row.nextRunAt)));
  return true;
}

/** The slots that passed while nothing ran: the latest ones, and how many came before them. */
interface Missed {
  slots: Date[];
  earlier: number;
}

const NONE_MISSED: Missed = { slots: [], earlier: 0 };

async function recordMissed(s: ScopedSession, due: Due, name: string, missed: Missed) {
  const { row } = due;
  const [oldest] = missed.slots;
  if (!oldest) return;
  const entry = (slot: Date, errorCode: DeliveryError, rowCount: number | null = null) => ({
    orgId: row.orgId,
    ownerId: row.ownerId,
    scheduleId: row.id,
    reportId: row.reportId ?? row.id,
    reportName: name,
    status: 'failed',
    format: row.format,
    errorCode,
    rowCount,
    ranAt: slot,
  });
  await s.tx.insert(reportDeliveries).values([
    // Just before the oldest listed one, so it reads after it in a newest-first list.
    ...(missed.earlier > 0
      ? [entry(new Date(oldest.getTime() - 1000), 'missedMore', missed.earlier)]
      : []),
    ...missed.slots.map((slot) => entry(slot, 'missed')),
  ]);
}

/** A run with no file: recorded for the owner to see, and paused when it cannot work again. */
async function recordFailure(
  s: ScopedSession,
  due: Due,
  name: string,
  code: DeliveryError,
  now: Date,
) {
  const { row } = due;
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
  await s.audit({
    action: 'reports.delivery.refused',
    entityType: AUDIT_DELIVERY,
    entityId: row.id,
    metadata: { reportId: row.reportId, ownerId: row.ownerId, reason: code },
  });
}

/** The owner is gone: nothing is made, the schedule pauses and an administrator is told. */
async function orphaned(
  db: Database,
  due: Due,
  name: string,
  now: Date,
  today: string,
  options: ScheduleSweepOptions,
) {
  const { row } = due;
  await withScope(db, systemActor(row.orgId), async (s) => {
    if (!(await release(s, due, now, 'ownerGone'))) return;
    await recordFailure(s, due, name, 'ownerGone', now);
    const [owner] = await s.tx
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, row.ownerId));
    const admins = await staffHolding(s.tx, row.orgId, 'core.user.manage', today);
    const ownerName = owner?.name ?? 'The owner';
    // Whose it was is what an administrator needs; a report with no words of its own is that.
    const theirs = `a scheduled report of ${ownerName}`;
    await tell(
      s,
      due,
      {
        event: reportOwnerGone,
        recipients: [...new Set(admins.map((a) => a.id))],
        vars: { reportName: name === NEUTRAL_REPORT ? theirs : name, ownerName },
        instead: [
          { reportName: theirs },
          { reportName: 'a scheduled report', ownerName: 'The owner' },
        ],
        path: '/staff/reports',
      },
      options,
    );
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
  slot: Date,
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
        // The dates are the slot's own: a run made late reports the month it was due for.
        now: slot,
        reportId: saved.id,
        rowLimit: options.rowLimit ?? FILE_ROWS,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      },
    );
    const sheet: Sheet = {
      title: name,
      columns: result.columns,
      rows: result.rows,
      notice: shortNotice(result),
    };
    return {
      sheet,
      bytes: await builtBytes(s, row.format as BuiltFormat, sheet),
      today: result.today,
      rows: result.rows.length,
      truncated: result.truncated !== null || result.notes.length > 0,
      rights: await rightsOf(s, dataset),
      columns: [...fieldsUsed(result.query)],
      dataset: dataset.id,
    };
  });
}

/** Stores the file, records the delivery and tells the owner. False when another pass has it. */
async function deliver(
  db: Database,
  actor: Actor,
  due: Due,
  name: string,
  made: Made,
  errorCode: 'timeout' | null,
  missed: Missed,
  now: Date,
  options: ScheduleSweepOptions,
): Promise<boolean> {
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
      options.deps ?? {},
    );
    return stored.document.id;
  });
  // A file nothing comes to point at is removed by a later pass.
  return withScope(db, actor, async (s) => {
    if (!(await release(s, due, now, null))) return false;
    await recordMissed(s, due, name, missed);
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
    const count = made.rows.toLocaleString('en-IN');
    const detail = [
      made.truncated
        ? `Not the whole report: the file says what is missing and holds ${count} rows.`
        : `${count} ${made.rows === 1 ? 'row' : 'rows'}.`,
      `It can be downloaded for ${DELIVERY_KEEP_DAYS} days.`,
    ].join(' ');
    await tell(
      s,
      due,
      {
        event: errorCode ? reportNotDelivered : reportReady,
        recipients: [row.ownerId],
        vars: errorCode
          ? { reportName: name, reason: REASON_WORDS.timeout }
          : { reportName: name, detail },
        instead: [{ reportName: NEUTRAL_REPORT }],
        path: `/staff/reports/saved/${row.reportId}`,
      },
      options,
    );
    return true;
  });
}

/** Records a run that produced no file, then tells the owner why. */
async function refuse(
  db: Database,
  due: Due,
  name: string,
  code: keyof typeof REASON_WORDS,
  pause: PauseReason | null,
  missed: Missed,
  now: Date,
  options: ScheduleSweepOptions,
): Promise<void> {
  const { row } = due;
  // The system writes this one: the owner may have lost the very rights a session would ask for.
  await withScope(db, systemActor(row.orgId), async (s) => {
    if (!(await release(s, due, now, pause))) return;
    await recordMissed(s, due, name, missed);
    await recordFailure(s, due, name, code, now);
    await tell(
      s,
      due,
      {
        event: reportNotDelivered,
        recipients: [row.ownerId],
        vars: { reportName: name, reason: REASON_WORDS[code] },
        instead: [{ reportName: NEUTRAL_REPORT }],
        path: '/staff/reports',
      },
      options,
    );
  });
}

/**
 * The report's name as its schedule's owner may be told it: the one it has now while they can open
 * it, else the one on their last file, else neutral words.
 */
async function nameFor(
  db: Database,
  actor: Actor,
  due: Due,
  now: Date,
  gone: boolean,
): Promise<string> {
  const { row } = due;
  if (row.reportId && !gone) {
    try {
      return (await withScope(db, actor, (s) => visibleReport(s, row.reportId!, now))).row.name;
    } catch (error) {
      if (!(error instanceof NotFoundError) && !(error instanceof AccessDeniedError)) throw error;
    }
  }
  return (await lastNames(db, [row.id])).get(row.id) ?? NEUTRAL_REPORT;
}

/** One due schedule. Whatever goes wrong, its owner finds a record of it. */
async function runOne(
  db: Database,
  due: Due,
  options: ScheduleSweepOptions,
  now: Date,
): Promise<boolean> {
  const { row, timezone } = due;
  const ids = { schedule: row.id, org: row.orgId };
  let name = NEUTRAL_REPORT;
  let missed = NONE_MISSED;
  try {
    const today = businessDate(timezone, now);
    const actor = await loadActor(db, { orgId: row.orgId, userId: row.ownerId, on: today });
    const gone = !actor.active || (await hasLeft(db, row.orgId, row.ownerId, today));
    name = await nameFor(db, actor, due, now, gone);
    if (gone) {
      await orphaned(db, due, name, now, today, options);
      return false;
    }
    // After a stop, the latest slot is run and the earlier ones are recorded as missed.
    const passed = dueSlots(ruleOf(row), timezone, row.nextRunAt, now);
    const slot = passed.slots.at(-1)!;
    missed = { slots: passed.slots.slice(0, -1), earlier: passed.earlier };
    let made: Made;
    let errorCode: 'timeout' | null = null;
    try {
      made = await make(db, actor, due, name, options, now, slot);
    } catch (error) {
      if (!(error instanceof ReportTimeoutError)) {
        logFailure(options, 'making a report', ids, error);
        const pause = pauseFor(error);
        await refuse(db, due, name, pause ?? 'failed', pause, missed, now, options);
        return false;
      }
      logFailure(options, 'making a report in time', ids, error);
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
        today: businessDate(timezone, slot),
        rows: 0,
        truncated: true,
        rights: null,
        columns: [],
        dataset: null,
      };
    }
    const delivered = await deliver(db, actor, due, name, made, errorCode, missed, now, options);
    return delivered && errorCode === null;
  } catch (error) {
    // Nothing was recorded: left claimed, and taken again once the claim is stale.
    if (error instanceof MessageNotSent) throw error;
    logFailure(options, 'a scheduled run', ids, error);
    await refuse(db, due, name, 'failed', null, missed, now, options);
    return false;
  }
}

/** The worker's pass: removes files no longer kept, then delivers what is due. Safe to repeat. */
export async function runScheduleSweep(
  db: Database,
  options: ScheduleSweepOptions = {},
): Promise<ScheduleSweepResult> {
  const now = options.now ?? new Date();
  const result: ScheduleSweepResult = { delivered: 0, failed: 0, expired: 0, removalFailed: 0 };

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
  await removeLeftFiles(db, options, result);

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
    } catch (error) {
      // Even the record failed: left claimed, taken again once the claim is stale. One schedule
      // must not stop the rest.
      result.failed += 1;
      logFailure(
        options,
        'recording a scheduled run',
        { schedule: item.row.id, org: item.row.orgId },
        error,
      );
    }
  }
  return result;
}
