import { and, asc, eq, inArray, lt, sql } from '@solarhr/db/orm';
import {
  billCaptures,
  billReaderSettings,
  billReads,
  documentVersions,
  type Database,
  type Executor,
} from '@solarhr/db';
import { businessDate, systemActor, withScope, type ScopedSession } from '@solarhr/core';
import { readDocument, type DocumentDeps } from '@solarhr/core/documents';
import { orgTimeZone } from '@solarhr/module-attendance';
import type { CaptureRow } from '../capture/capture';
import { now as clockNow } from '../clock';
import { cleanReading, type Proposed } from '../pure/reading';
import { dimensionsOn } from '../settings';
import {
  MAX_READ_BYTES,
  READABLE_MEDIA_TYPES,
  ReadFailure,
  readerConfigFrom,
  type BillReader,
  type ReadableMediaType,
  type ReaderConfig,
} from './reader';

/*
 * Reading a bill photo: queued with the upload, done by the worker, confirmed by the person.
 * The worker holds no transaction while the reader works. Nothing of a bill or of what was read
 * from it is logged or audited: states and short codes only.
 */

export type ReadRow = typeof billReads.$inferSelect;
export type ReadState = ReadRow['state'];

/** `ready`: a key is set and the company switched reading on. */
export type ReaderAvailability = 'ready' | 'off' | 'not_configured';

export const READ_TIMEOUT_MS = 45_000;
/** How long a queued read waits for a reader before a worker without one marks it skipped. */
export const NO_READER_GRACE_SECONDS = 60;

export async function readerSwitchedOn(ex: Executor, orgId: string): Promise<boolean> {
  const [row] = await ex
    .select({ enabled: billReaderSettings.enabled })
    .from(billReaderSettings)
    .where(eq(billReaderSettings.orgId, orgId));
  return row?.enabled ?? false;
}

export async function readerAvailability(
  ex: Executor,
  orgId: string,
  config: ReaderConfig = readerConfigFrom(process.env),
): Promise<ReaderAvailability> {
  if (!config.apiKey) return 'not_configured';
  return (await readerSwitchedOn(ex, orgId)) ? 'ready' : 'off';
}

const readable = (mediaType: string): mediaType is ReadableMediaType =>
  (READABLE_MEDIA_TYPES as readonly string[]).includes(mediaType);

/** Asks for a new capture to be read, when reading is ready. A file it cannot take is marked so. */
export async function queueRead(
  s: ScopedSession,
  capture: CaptureRow,
  config: ReaderConfig = readerConfigFrom(process.env),
): Promise<ReadRow | null> {
  if ((await readerAvailability(s.tx, s.actor.orgId, config)) !== 'ready') return null;
  const problem = !readable(capture.mediaType)
    ? 'unsupported_type'
    : capture.sizeBytes > MAX_READ_BYTES
      ? 'too_large'
      : null;
  const [row] = await s.tx
    .insert(billReads)
    .values({
      orgId: s.actor.orgId,
      captureId: capture.id,
      requestedBy: s.actor.userId!,
      ...(problem ? { state: 'skipped', errorCode: problem, finishedAt: clockNow() } : {}),
    })
    .returning();
  return row!;
}

export async function readsOf(
  s: ScopedSession,
  captureIds: readonly string[],
): Promise<Map<string, ReadRow>> {
  if (captureIds.length === 0) return new Map();
  const rows = await s.tx
    .select()
    .from(billReads)
    .where(and(eq(billReads.orgId, s.actor.orgId), inArray(billReads.captureId, [...captureIds])));
  return new Map(rows.map((r) => [r.captureId, r]));
}

export const proposedOf = (read: ReadRow | undefined): Proposed => read?.proposed ?? {};

/** Keeps what the person confirmed beside what was proposed. A reading still running is dropped. */
export async function confirmRead(
  s: ScopedSession,
  read: ReadRow,
  confirmed: Record<string, string>,
): Promise<void> {
  if (read.confirmedAt) return;
  const open = read.state === 'queued' || read.state === 'running';
  await s.tx
    .update(billReads)
    .set({
      confirmed,
      confirmedAt: clockNow(),
      ...(open ? { state: 'abandoned', finishedAt: clockNow() } : {}),
    })
    .where(eq(billReads.id, read.id));
}

export interface ReadSweepResult {
  done: number;
  failed: number;
  timedOut: number;
  skipped: number;
  /** Why readings did not happen, for the worker's log: nothing of a bill, a person or the key. */
  problems: ReadProblem[];
}

export interface ReadProblem {
  captureId: string;
  code: string;
  errorClass: string;
  /** The provider's HTTP status, when it answered. */
  status: number | null;
}

/**
 * The provider refused the key (`reader_auth`) or does not know the model (`reader_config`): HR's
 * to fix, said at once. A 400 is not one of them: a single bad picture answers it too.
 */
export const SETUP_PROBLEMS = ['reader_auth', 'reader_config'] as const;
export type SetupProblem = (typeof SETUP_PROBLEMS)[number];
export const isSetupProblem = (code: string | null): code is SetupProblem =>
  (SETUP_PROBLEMS as readonly (string | null)[]).includes(code);

/** The provider answered and it was the bill that would not read. */
const BILL_FAILURES = ['unreadable', 'declined', 'nothing_usable', 'too_large', 'unsupported_type'];
/** The bill never left: the file or the database failed here, which says nothing of the provider. */
export const NOT_SENT = 'not_sent';
/** So many reads in a row without an answer are no longer about the bills. */
export const FAILING_STREAK = 5;
export type ReaderProblem = SetupProblem | 'reader_failing';

/**
 * What HR is told is wrong with reading, from how the latest reads ended, newest first: a refused
 * key or model until the provider answers again, or a run of reads none of which it answered (a
 * wrong model or setting that only shows as a 400, or an outage). The run counts only when it
 * spans two people: one person's five bad pictures look the same. Reads never sent are left out
 * by the caller.
 */
export function problemFrom(
  latest: readonly { state: ReadState; errorCode: string | null; requestedBy: string }[],
): ReaderProblem | null {
  const recent = latest.slice(0, FAILING_STREAK);
  for (const read of recent) {
    if (read.state === 'done' || BILL_FAILURES.includes(read.errorCode ?? '')) return null;
    if (isSetupProblem(read.errorCode)) return read.errorCode;
  }
  const people = new Set(recent.map((read) => read.requestedBy));
  return recent.length === FAILING_STREAK && people.size > 1 ? 'reader_failing' : null;
}

/** `asked`: the bill had been handed to the reader, so a status is the provider's answer. */
function problemOf(captureId: string, error: unknown, asked: boolean): ReadProblem {
  const errorClass = error instanceof Error ? error.constructor.name : typeof error;
  if (error instanceof ReadFailure) {
    return { captureId, code: error.code, errorClass, status: null };
  }
  const given = (error as { status?: unknown } | null)?.status;
  const status = asked && typeof given === 'number' ? given : null;
  const code = !asked
    ? NOT_SENT
    : status === 401 || status === 403
      ? 'reader_auth'
      : status === 404
        ? 'reader_config'
        : 'reader_error';
  return { captureId, code, errorClass, status };
}

export interface ReadSweepOptions {
  /** Null on a machine with no key (and on a demo site): queued reads are marked skipped. */
  reader: BillReader | null;
  timeoutMs?: number;
  limit?: number;
  documents?: DocumentDeps;
  /** The categories offered to the reader, when the caller already knows the date. */
  now?: () => Date;
}

async function withDeadline<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ReadFailure('timed_out'));
    }, ms);
  });
  try {
    // The race holds even for a reader that pays the signal no attention.
    return await Promise.race([run(controller.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Runs queued readings, one after the other. Never throws for one bad bill. */
export async function runBillReadSweep(
  db: Database,
  options: ReadSweepOptions,
): Promise<ReadSweepResult> {
  const now = options.now ?? clockNow;
  const timeoutMs = options.timeoutMs ?? READ_TIMEOUT_MS;
  const result: ReadSweepResult = {
    done: 0,
    failed: 0,
    timedOut: 0,
    skipped: 0,
    problems: [],
  };

  // A reading left running by a worker that stopped is given up, so the screen stops waiting.
  const stale = await db
    .update(billReads)
    .set({ state: 'timed_out', errorCode: 'timed_out', finishedAt: now() })
    .where(
      and(
        eq(billReads.state, 'running'),
        lt(billReads.startedAt, new Date(now().getTime() - timeoutMs * 3)),
      ),
    )
    .returning({ id: billReads.id });
  result.timedOut += stale.length;

  // One at a time: what is still waiting can be stopped, and nothing is marked long before it is sent.
  const take = () =>
    db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(billReads)
        .where(
          and(
            eq(billReads.state, 'queued'),
            // With nothing to read it, a new one is left a moment for whoever else may (the demo
            // story reads its own, with the stand-in, right after asking).
            options.reader
              ? undefined
              : sql`${billReads.requestedAt} < now() - make_interval(secs => ${NO_READER_GRACE_SECONDS})`,
          ),
        )
        .orderBy(asc(billReads.requestedAt))
        .limit(1)
        .for('update', { skipLocked: true });
      if (!row) return null;
      await tx
        .update(billReads)
        .set({
          state: 'running',
          startedAt: now(),
          provider: options.reader?.provider ?? null,
          model: options.reader?.model ?? null,
        })
        .where(eq(billReads.id, row.id));
      return row;
    });

  for (let taken = 0; taken < (options.limit ?? 10); taken += 1) {
    const read = await take();
    if (!read) break;
    const finish = (state: ReadState, patch: { errorCode?: string; proposed?: Proposed } = {}) =>
      withScope(db, systemActor(read.orgId), async (s) => {
        const updated = await s.tx
          .update(billReads)
          .set({
            state,
            errorCode: patch.errorCode ?? null,
            proposed: patch.proposed ?? null,
            finishedAt: now(),
          })
          // Switched off or typed by hand meanwhile: that decision stands.
          .where(and(eq(billReads.id, read.id), eq(billReads.state, 'running')))
          .returning({ id: billReads.id });
        if (updated.length === 0) return;
        await s.audit({
          action: `expenses.bill.read_${state}`,
          entityType: 'expenses.bill_capture',
          entityId: read.captureId,
          metadata: {
            ...(patch.proposed ? { fields: Object.keys(patch.proposed).length } : {}),
            ...(patch.errorCode ? { code: patch.errorCode } : {}),
          },
        });
      });
    let asked = false;
    const skip = async (reason: string) => {
      await finish(reason === 'switched_off' ? 'abandoned' : 'skipped', { errorCode: reason });
      result.skipped += 1;
    };
    try {
      const work = await withScope(db, systemActor(read.orgId), async (s) => {
        if (!options.reader) return { skip: 'not_configured' } as const;
        const [capture] = await s.tx
          .select()
          .from(billCaptures)
          .where(eq(billCaptures.id, read.captureId));
        if (!capture || capture.discardedAt) return { skip: 'discarded' } as const;
        const [version] = await s.tx
          .select({ id: documentVersions.id })
          .from(documentVersions)
          .where(
            and(
              eq(documentVersions.documentId, capture.documentId),
              eq(documentVersions.versionNo, capture.versionNo),
            ),
          );
        if (!version) return { skip: 'no_file' } as const;
        const file = await readDocument(
          s,
          capture.documentId,
          { versionId: version.id },
          options.documents ?? {},
        );
        const today = businessDate(await orgTimeZone(s), now());
        const categories = await dimensionsOn(s, 'category', today);
        return {
          input: {
            bytes: new Uint8Array(file.bytes),
            mediaType: capture.mediaType,
            categories: [...categories.values()]
              .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
              .map((c) => ({ code: c.code, name: c.name })),
          },
          today,
        } as const;
      });
      if ('skip' in work) {
        await skip(work.skip);
        continue;
      }
      const { input, today } = work;
      if (!readable(input.mediaType) || input.bytes.length > MAX_READ_BYTES) {
        await skip(readable(input.mediaType) ? 'too_large' : 'unsupported_type');
        continue;
      }
      const mediaType = input.mediaType;
      // The last thing before the bill leaves, after its file was fetched: stopped, typed by hand
      // or switched off since it was taken, and it is not sent.
      const held = await withScope(db, systemActor(read.orgId), async (s) => {
        const [still] = await s.tx
          .select({ state: billReads.state })
          .from(billReads)
          .where(eq(billReads.id, read.id));
        if (still?.state !== 'running') return 'stopped';
        // The stand-in serves tests and the demo story; a model is used only while switched on.
        if (options.reader!.provider === 'claude' && !(await readerSwitchedOn(s.tx, read.orgId))) {
          return 'switched_off';
        }
        return null;
      });
      if (held) {
        await skip(held);
        continue;
      }
      asked = true;
      const raw = await withDeadline(timeoutMs, (signal) =>
        options.reader!.read(
          { bytes: input.bytes, mediaType, categories: input.categories },
          signal,
        ),
      );
      const proposed = cleanReading(raw, {
        categories: new Set(input.categories.map((c) => c.code)),
        today,
      });
      if (Object.keys(proposed).length === 0) {
        await finish('failed', { errorCode: 'nothing_usable' });
        result.failed += 1;
      } else {
        await finish('done', { proposed });
        result.done += 1;
      }
    } catch (error) {
      const problem = problemOf(read.captureId, error, asked);
      result.problems.push(problem);
      if (problem.code === 'timed_out') {
        await finish('timed_out', { errorCode: problem.code });
        result.timedOut += 1;
      } else {
        await finish('failed', { errorCode: problem.code });
        result.failed += 1;
      }
    }
  }
  return result;
}

/** Every reading not yet done is given up (the switch was turned off). */
export async function abandonOpenReads(s: ScopedSession): Promise<number> {
  const rows = await s.tx
    .update(billReads)
    .set({ state: 'abandoned', errorCode: 'switched_off', finishedAt: clockNow() })
    .where(
      and(eq(billReads.orgId, s.actor.orgId), sql`${billReads.state} in ('queued', 'running')`),
    )
    .returning({ id: billReads.id });
  return rows.length;
}
