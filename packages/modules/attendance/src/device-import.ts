import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, gte, inArray, lte, sql } from '@solarhr/db/orm';
import {
  attendanceDailyRecords,
  attendanceDeviceImports,
  attendanceDeviceLines,
  attendanceDeviceUsers,
  attendancePunches,
} from '@solarhr/db';
import { ConflictError, ValidationError, type ScopedSession } from '@solarhr/core';
import { now as clockNow } from './clock';
import { loadDirectory, orgTimeZone, recomputeDays, trustedSession } from './compute';
import { owningDayIn } from './device-days';
import { closedDays, dayKey } from './device-seams';
import {
  DEVICE_AUDIT,
  importableDevicesResource,
  peopleInScope,
  personLabels,
  type DeviceRow,
} from './devices';
import { addDays, dayStartMs, zonedMs } from './engine';
import { attendancePermissions as p } from './permissions';
import { writePunch } from './punch';
import {
  LOG_LIMITS,
  logFormatSchema,
  parseDeviceLog,
  type LogProblem,
  type LogRead,
} from './pure/device-log';

/*
 * Bringing a device's log in (WP-63a, ATT-02). A dry run says what would happen; the import does
 * it. Both work from the same plan, so what was shown is what is done. A read becomes a punch
 * through the same write as any punch (writePunch), with source `device`: it is refused for a
 * closed period, it carries no position and no photo (its location is "not checked"), and the days
 * it touches are worked out again in the ordinary way. A read is kept once per device, user id and
 * time, so importing the same file again changes nothing; a read that could not become a punch yet
 * (nobody mapped, period closed) waits and can be run again.
 */

/** The most punches one import makes; the rest of a longer log waits and is run next. */
export const IMPORT_PUNCH_LIMIT = 10_000;

export interface DeviceImportInput {
  deviceId: string;
  /** Absent: run the reads already kept and still waiting. */
  file?: { name: string; text: string } | undefined;
}

export interface DeviceImportReport {
  /** Lines of the file that hold something (a re-run: the waiting reads). */
  rows: number;
  unreadable: LogProblem[];
  unreadableCount: number;
  /** Reads that will become punches (or did). */
  toImport: number;
  /** Reads an earlier import already dealt with. */
  already: number;
  /** A second read of the same person within the device's repeat time, or the same line twice. */
  repeats: number;
  unknown: { deviceUserId: string; reads: number }[];
  closed: { reads: number; dates: string[] };
  noEmployment: number;
  outsideAccess: number;
  future: number;
  people: { deviceUserId: string; name: string; employeeCode: string; reads: number }[];
  /** Days already worked out that get new punches and are worked out again. */
  daysChanging: number;
  /** Days with no record yet. */
  daysNew: number;
  from: string | null;
  to: string | null;
  /** Reads left waiting because one import makes at most 10,000 punches: run them next. */
  later: number;
}

type Outcome =
  | 'import'
  | 'repeat'
  | 'unknown'
  | 'closed'
  | 'noEmployment'
  | 'outsideAccess'
  | 'future'
  | 'later';

interface Candidate {
  line: number;
  userId: string;
  at: Date;
  direction: 'in' | 'out' | null;
  writtenAs: string;
  /** The kept read this is, when an earlier import carried it. */
  keptId: string | null;
  deviceDate: string;
  personId?: string;
  workDate?: string;
  outcome?: Outcome;
  /** The direction the punch takes. */
  as?: 'in' | 'out';
}

interface Plan {
  device: DeviceRow;
  candidates: Candidate[];
  report: DeviceImportReport;
}

const instantOf = (read: LogRead, timeZone: string): Date =>
  new Date(
    zonedMs(read.date, read.time.slice(0, 5), timeZone) + Number(read.time.slice(6, 8)) * 1000,
  );

const localDate = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);

const chunks = <T>(list: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

/** The reads of the file that no earlier import has dealt with, and what was already there. */
async function fromFile(
  s: ScopedSession,
  device: DeviceRow,
  text: string,
): Promise<{
  candidates: Candidate[];
  rows: number;
  already: number;
  repeats: number;
  unreadable: LogProblem[];
}> {
  if (Buffer.byteLength(text, 'utf8') > LOG_LIMITS.bytes)
    throw new ValidationError('errors.attendance.deviceFileTooLarge');
  const format = logFormatSchema.parse(device.definition);
  const parsed = parseDeviceLog(format, text);
  if (parsed.lines > LOG_LIMITS.lines)
    throw new ValidationError('errors.attendance.deviceFileTooLarge');
  if (parsed.reads.length === 0) throw new ValidationError('errors.attendance.deviceNoReads');
  const seen = new Map<string, Candidate>();
  let repeats = 0;
  for (const read of parsed.reads) {
    const at = instantOf(read, device.timeZone);
    const key = `${read.userId}|${at.getTime()}`;
    if (seen.has(key)) {
      repeats += 1;
      continue;
    }
    seen.set(key, {
      line: read.line,
      userId: read.userId,
      at,
      direction: read.direction,
      writtenAs: read.writtenAs,
      keptId: null,
      deviceDate: read.date,
    });
  }
  const times = [...seen.values()].map((c) => c.at.getTime());
  // Two days either side: a corrected device time zone moves every instant of the same file.
  const margin = 2 * 86_400_000;
  const first = times.reduce((a, b) => Math.min(a, b));
  const lastTime = times.reduce((a, b) => Math.max(a, b));
  const kept = await s.tx
    .select({
      id: attendanceDeviceLines.id,
      userId: attendanceDeviceLines.deviceUserId,
      at: attendanceDeviceLines.occurredAt,
      writtenAs: attendanceDeviceLines.writtenAs,
      status: attendanceDeviceLines.status,
    })
    .from(attendanceDeviceLines)
    .where(
      and(
        eq(attendanceDeviceLines.orgId, s.actor.orgId),
        eq(attendanceDeviceLines.deviceId, device.id),
        gte(attendanceDeviceLines.occurredAt, new Date(first - margin)),
        lte(attendanceDeviceLines.occurredAt, new Date(lastTime + margin)),
      ),
    );
  const byKey = new Map(kept.map((k) => [`${k.userId}|${k.at.getTime()}`, k]));
  // The same read as written is the same read, whatever instant the settings now make of it.
  const byText = new Map(kept.map((k) => [`${k.userId}|${k.writtenAs}`, k]));
  let already = 0;
  const candidates: Candidate[] = [];
  for (const [key, candidate] of seen) {
    const was = byKey.get(key) ?? byText.get(`${candidate.userId}|${candidate.writtenAs}`);
    if (was && was.status !== 'waiting') already += 1;
    else candidates.push({ ...candidate, keptId: was?.id ?? null });
  }
  return { candidates, rows: parsed.lines, already, repeats, unreadable: parsed.problems };
}

async function fromWaiting(s: ScopedSession, device: DeviceRow): Promise<Candidate[]> {
  const rows = await s.tx
    .select()
    .from(attendanceDeviceLines)
    .where(
      and(
        eq(attendanceDeviceLines.orgId, s.actor.orgId),
        eq(attendanceDeviceLines.deviceId, device.id),
        eq(attendanceDeviceLines.status, 'waiting'),
      ),
    )
    .orderBy(asc(attendanceDeviceLines.occurredAt))
    .limit(LOG_LIMITS.lines);
  return rows.map((r) => ({
    line: r.lineNo,
    userId: r.deviceUserId,
    at: r.occurredAt,
    direction: r.direction as 'in' | 'out' | null,
    writtenAs: r.writtenAs,
    keptId: r.id,
    deviceDate: localDate(r.occurredAt, device.timeZone),
  }));
}

interface Entry {
  ms: number;
  direction: 'in' | 'out';
  date: string;
}

/**
 * The direction each read takes. A punch the system made (the automatic check-out) is not a read of
 * the person's, so it takes no part.
 */
function directionFor(rule: string, candidate: Candidate, day: readonly Entry[]): 'in' | 'out' {
  if (rule === 'file' && candidate.direction) return candidate.direction;
  const before = day.filter((e) => e.ms < candidate.at.getTime());
  if (rule === 'first_last') return before.length > 0 ? 'out' : 'in';
  return before.at(-1)?.direction === 'in' ? 'out' : 'in';
}

/** Decides what each read becomes. Writes nothing. */
async function resolve(
  s: ScopedSession,
  device: DeviceRow,
  candidates: Candidate[],
  at: Date,
): Promise<void> {
  const mappings = await s.tx
    .select()
    .from(attendanceDeviceUsers)
    .where(
      and(
        eq(attendanceDeviceUsers.orgId, s.actor.orgId),
        eq(attendanceDeviceUsers.deviceId, device.id),
      ),
    );
  for (const c of candidates) {
    // A time still to come is a wrong device clock, whoever it names: it is never kept.
    if (c.at.getTime() > at.getTime()) {
      c.outcome = 'future';
      continue;
    }
    const mapping = mappings.find(
      (m) =>
        m.deviceUserId === c.userId &&
        m.effectiveFrom <= c.deviceDate &&
        (m.effectiveTo === null || m.effectiveTo >= c.deviceDate),
    );
    if (mapping) c.personId = mapping.personId;
    else c.outcome = 'unknown';
  }
  const ids = [...new Set(candidates.flatMap((c) => (c.personId ? [c.personId] : [])))];
  const inScope = await peopleInScope(s, ids, p['attendance.device.import']);
  for (const c of candidates)
    if (!c.outcome && !inScope.has(c.personId!)) c.outcome = 'outsideAccess';
  const open = candidates.filter((c) => !c.outcome);
  if (open.length === 0) return;
  const people = [...new Set(open.map((c) => c.personId!))];
  const dates = open.map((c) => c.deviceDate).sort();
  const from = addDays(dates[0]!, -2);
  const to = addDays(dates.at(-1)!, 2);
  const trusted = trustedSession(s);
  const timeZone = await orgTimeZone(s);
  const directory = await loadDirectory(trusted, people, addDays(from, -1), addDays(to, 1));
  for (const c of open) {
    const day = owningDayIn(directory, timeZone, c.personId!, c.at);
    c.workDate = day.date;
    if (!day.seated) c.outcome = 'noEmployment';
  }
  const seated = open.filter((c) => !c.outcome);
  const closed = await closedDays(
    trusted,
    seated.map((c) => ({ personId: c.personId!, date: c.workDate! })),
  );
  for (const c of seated) if (closed.has(dayKey(c.personId!, c.workDate!))) c.outcome = 'closed';

  const existing = await s.tx
    .select({
      personId: attendancePunches.personId,
      at: attendancePunches.punchedAt,
      direction: attendancePunches.direction,
      source: attendancePunches.source,
    })
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, s.actor.orgId),
        inArray(attendancePunches.personId, people),
        gte(attendancePunches.punchedAt, new Date(dayStartMs(from, timeZone))),
        lte(attendancePunches.punchedAt, new Date(dayStartMs(addDays(to, 1), timeZone))),
      ),
    )
    .orderBy(asc(attendancePunches.punchedAt), asc(attendancePunches.id));
  const timeline = new Map<string, Entry[]>();
  const listOf = (personId: string) => {
    let list = timeline.get(personId);
    if (!list) timeline.set(personId, (list = []));
    return list;
  };
  for (const punch of existing) {
    if (punch.source === 'system') continue;
    listOf(punch.personId).push({
      ms: punch.at.getTime(),
      direction: punch.direction as 'in' | 'out',
      date: owningDayIn(directory, timeZone, punch.personId, punch.at).date,
    });
  }
  const gap = device.repeatSeconds * 1000;
  const byFile = device.directionRule === 'file';
  let made = 0;
  const inOrder = seated.filter((x) => !x.outcome).sort((a, b) => a.at.getTime() - b.at.getTime());
  for (const c of inOrder) {
    // In time order, so what waits is what came last and its turn finds the earlier punches.
    if (made >= IMPORT_PUNCH_LIMIT) {
      c.outcome = 'later';
      continue;
    }
    const list = listOf(c.personId!);
    const ms = c.at.getTime();
    const repeated = list.some(
      (e) => Math.abs(e.ms - ms) <= gap && (!byFile || !c.direction || e.direction === c.direction),
    );
    if (repeated) {
      c.outcome = 'repeat';
      continue;
    }
    c.as = directionFor(
      device.directionRule,
      c,
      list.filter((e) => e.date === c.workDate),
    );
    c.outcome = 'import';
    made += 1;
    list.push({ ms, direction: c.as, date: c.workDate! });
    list.sort((a, b) => a.ms - b.ms);
  }
}

async function plan(s: ScopedSession, input: DeviceImportInput, at: Date): Promise<Plan> {
  const device = await s.get(importableDevicesResource, input.deviceId);
  if (!device.active) throw new ConflictError('errors.attendance.deviceInactive');
  let candidates: Candidate[];
  let rows: number;
  let already = 0;
  let inFile = 0;
  let unreadable: LogProblem[] = [];
  if (input.file) {
    const read = await fromFile(s, device, input.file.text);
    ({ candidates, rows, already, unreadable } = read);
    inFile = read.repeats;
  } else {
    candidates = await fromWaiting(s, device);
    rows = candidates.length;
  }
  await resolve(s, device, candidates, at);

  const of = (outcome: Outcome) => candidates.filter((c) => c.outcome === outcome);
  const imports = of('import');
  const unknown = new Map<string, number>();
  for (const c of of('unknown')) unknown.set(c.userId, (unknown.get(c.userId) ?? 0) + 1);
  const closed = of('closed');
  const byUser = new Map<string, { personId: string; reads: number }>();
  for (const c of imports) {
    const row = byUser.get(c.userId) ?? { personId: c.personId!, reads: 0 };
    row.reads += 1;
    byUser.set(c.userId, row);
  }
  const labels = await personLabels(
    s,
    [...byUser.values()].map((x) => x.personId),
  );
  const days = new Set(imports.map((c) => dayKey(c.personId!, c.workDate!)));
  const workDates = imports.map((c) => c.workDate!).sort();
  let changing = 0;
  if (days.size > 0) {
    const records = await s.tx
      .select({
        personId: attendanceDailyRecords.personId,
        date: attendanceDailyRecords.workDate,
      })
      .from(attendanceDailyRecords)
      .where(
        and(
          eq(attendanceDailyRecords.orgId, s.actor.orgId),
          inArray(attendanceDailyRecords.personId, [...new Set(imports.map((c) => c.personId!))]),
          gte(attendanceDailyRecords.workDate, workDates[0]!),
          lte(attendanceDailyRecords.workDate, workDates.at(-1)!),
        ),
      );
    changing = records.filter((r) => days.has(dayKey(r.personId, r.date))).length;
  }
  const seenDates = candidates.map((c) => c.workDate ?? c.deviceDate).sort();
  return {
    device,
    candidates,
    report: {
      rows,
      unreadable: unreadable.slice(0, 50),
      unreadableCount: unreadable.length,
      toImport: imports.length,
      already,
      repeats: of('repeat').length + inFile,
      unknown: [...unknown]
        .map(([deviceUserId, reads]) => ({ deviceUserId, reads }))
        .sort((a, b) => a.deviceUserId.localeCompare(b.deviceUserId, 'en', { numeric: true })),
      closed: {
        reads: closed.length,
        dates: [...new Set(closed.map((c) => c.workDate!))].sort(),
      },
      noEmployment: of('noEmployment').length,
      outsideAccess: of('outsideAccess').length,
      future: of('future').length,
      people: [...byUser]
        .map(([deviceUserId, x]) => ({
          deviceUserId,
          reads: x.reads,
          ...(labels.get(x.personId) ?? { name: '', employeeCode: '' }),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      daysChanging: changing,
      daysNew: days.size - changing,
      from: seenDates[0] ?? null,
      to: seenDates.at(-1) ?? null,
      later: of('later').length,
    },
  };
}

/** The dry run: the whole plan, with nothing written. */
export async function previewDeviceImport(
  s: ScopedSession,
  input: DeviceImportInput,
  options: { now?: Date } = {},
): Promise<DeviceImportReport> {
  return (await plan(s, input, options.now ?? clockNow())).report;
}

export async function runDeviceImport(
  s: ScopedSession,
  input: DeviceImportInput,
  options: { now?: Date } = {},
): Promise<DeviceImportReport & { importId: string }> {
  const at = options.now ?? clockNow();
  // Imports take turns, so two never decide from the same punches.
  await s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`attendance:device-import:${s.actor.orgId}`}))`,
  );
  const { device, candidates, report } = await plan(s, input, at);
  const sha256 = input.file
    ? createHash('sha256').update(input.file.text, 'utf8').digest('hex')
    : null;
  const importId = randomUUID();
  const counts = {
    rows: report.rows,
    imported: report.toImport,
    already: report.already,
    repeats: report.repeats,
    unknown: report.unknown.reduce((n, x) => n + x.reads, 0),
    closed: report.closed.reads,
    noEmployment: report.noEmployment,
    outsideAccess: report.outsideAccess,
    future: report.future,
    later: report.later,
    unreadable: report.unreadableCount,
    daysChanged: report.daysChanging,
  };
  await s.tx.insert(attendanceDeviceImports).values({
    id: importId,
    orgId: s.actor.orgId,
    deviceId: device.id,
    kind: input.file ? 'file' : 'rerun',
    fileName: input.file?.name.slice(0, 200) ?? null,
    fileSha256: sha256,
    readWith: {
      definition: device.definition,
      directionRule: device.directionRule,
      repeatSeconds: device.repeatSeconds,
      timeZone: device.timeZone,
    },
    counts,
    firstDate: report.from,
    lastDate: report.to,
    importedBy: s.actor.userId!,
    importedAt: at,
  });

  const trusted = trustedSession(s);
  const lineValues = (c: Candidate, id: string) => ({
    id,
    orgId: s.actor.orgId,
    deviceId: device.id,
    importId,
    lineNo: c.line,
    deviceUserId: c.userId,
    occurredAt: c.at,
    writtenAs: c.writtenAs,
    direction: c.direction,
  });
  const touched = new Map<string, Set<string>>();
  for (const c of candidates) {
    if (c.outcome !== 'import') continue;
    const lineId = c.keptId ?? randomUUID();
    const punch = await writePunch(
      trusted,
      {
        personId: c.personId!,
        workDate: c.workDate!,
        at: c.at,
        clientTime: null,
        direction: c.as!,
        kind: 'office',
        source: 'device',
        idempotencyKey: `device:${lineId}`,
        selfieDocumentId: null,
        // A device read carries no position, so it never satisfies a location check.
        location: { status: 'not_checked', distanceM: null, accuracyM: null },
        createdBy: s.actor.userId,
      },
      { auditAs: s, from: { importId, line: c.line } },
    );
    const used = { status: 'imported', punchId: punch.id, workDate: c.workDate! };
    if (c.keptId)
      await s.tx
        .update(attendanceDeviceLines)
        .set(used)
        .where(eq(attendanceDeviceLines.id, c.keptId));
    else await s.tx.insert(attendanceDeviceLines).values({ ...lineValues(c, lineId), ...used });
    let dayPeople = touched.get(c.workDate!);
    if (!dayPeople) touched.set(c.workDate!, (dayPeople = new Set()));
    dayPeople.add(c.personId!);
  }
  const repeats = candidates.filter((c) => c.outcome === 'repeat');
  const keptRepeats = repeats.flatMap((c) => (c.keptId ? [c.keptId] : []));
  for (const ids of chunks(keptRepeats, 500))
    await s.tx
      .update(attendanceDeviceLines)
      .set({ status: 'repeat' })
      .where(inArray(attendanceDeviceLines.id, ids));
  // New reads that are no punch: a repeat is finished, the rest wait. A time still to come is not
  // kept at all (the device's clock is wrong).
  const others = candidates.filter(
    (c) => !c.keptId && c.outcome !== 'import' && c.outcome !== 'future',
  );
  for (const part of chunks(others, 500))
    await s.tx.insert(attendanceDeviceLines).values(
      part.map((c) => ({
        ...lineValues(c, randomUUID()),
        status: c.outcome === 'repeat' ? 'repeat' : 'waiting',
        workDate: c.workDate ?? null,
      })),
    );

  for (const [date, ids] of [...touched].sort(([a], [b]) => a.localeCompare(b)))
    await recomputeDays(trusted, { personIds: [...ids], from: date, to: date, now: at });

  await s.audit({
    action: input.file ? 'attendance.device.imported' : 'attendance.device.rerun',
    entityType: DEVICE_AUDIT.import,
    entityId: importId,
    metadata: { deviceId: device.id, ...counts, ...(sha256 ? { sha256 } : {}) },
  });
  return { ...report, importId };
}
