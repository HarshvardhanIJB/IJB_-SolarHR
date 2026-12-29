import { createHash, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, lte, sql } from '@solarhr/db/orm';
import {
  approvalAssignments,
  attendanceDailyRecords,
  attendanceDeviceImports,
  attendanceDeviceLines,
  attendanceDeviceUsers,
  attendancePunches,
  auditLog,
  people,
  users,
} from '@solarhr/db';
import {
  businessDate,
  ConflictError,
  notify,
  submitForApproval,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { now as clockNow } from './clock';
import { loadDirectory, orgTimeZone, recomputeDays, trustedSession } from './compute';
import { owningDayIn } from './device-days';
import { decidedDays } from './device-decisions';
import { dayEffects, statusRank } from './device-effect';
import { confirmers, hasHrAdministrator } from './device-people';
import { closedDays, dayKey } from './device-seams';
import {
  DEVICE_AUDIT,
  DEVICE_CONFIRMED as CONFIRMED,
  DEVICE_IMPORT_APPROVAL,
  type ConfirmationOutcome,
  importableDevicesResource,
  peopleInScope,
  personLabels,
  type DeviceRow,
} from './devices';
import { devicePolicy } from './device-settings';
import { addDays, dayStartMs, zonedMs } from './engine';
import { attendanceEvents } from './events';
import { attendancePermissions as p } from './permissions';
import { writePunch } from './punch';
import {
  columnsOf,
  directionOf,
  IMPORT_PUNCH_LIMIT,
  LOG_LIMITS,
  logFormatSchema,
  parseDeviceLog,
  readWrittenAs,
  type LogFormat,
  type LogProblem,
} from './pure/device-log';

/*
 * Bringing a device's log in (WP-63a, ATT-02). A dry run says what would happen; the import does
 * it. Both work from the same plan, so what was shown is what is done. A read becomes a punch
 * through the same write as any punch (writePunch), with source `device`: it is refused for a
 * closed period, it carries no position and no photo (its location is "not checked"), and the days
 * it touches are worked out again in the ordinary way. A read is kept once per device, user id and
 * the time as written, so importing the same file again changes nothing; a read that could not
 * become a punch yet (nobody mapped, period closed, held back by the importer) waits, and is read
 * again under the settings the device has by then when it is run.
 */

export interface DeviceImportInput {
  deviceId: string;
  /** Absent: run the reads already kept and still waiting. */
  file?: { name: string; bytes: Uint8Array } | undefined;
  /** Keep waiting the reads of days that would be left without a check-out or with two arrivals. */
  holdOpenDays?: boolean | undefined;
  /** The fingerprint of the dry run being confirmed: the import is refused if the plan has moved. */
  expect?: string | undefined;
}

export type WaitingReason =
  | 'unmatched'
  | 'closed'
  | 'noEmployment'
  | 'outsideAccess'
  | 'later'
  | 'held'
  | 'columns'
  /** The importer's own read: someone else has to confirm it. */
  | 'own'
  /** Waiting for a second person: the day has punches or a decision, or the read is old. */
  | 'confirm'
  | 'rejected';

export type DayProblemKind = 'noCheckOut' | 'twoArrivals';

/** How many of the dropped reads a report names; the counts always cover all of them. */
export const DROPPED_LISTED = 100;

/** One read as it will be stored: what the file wrote beside what it was taken to mean. */
export interface ReadSample {
  written: string;
  /** In the organisation's time zone, as every attendance screen will show it. */
  date: string;
  time: string;
  direction: 'in' | 'out';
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
  /** Reads left waiting because one import makes at most 2,000 punches: run them next. */
  later: number;
  /** Reads left waiting because the importer keeps their days back. */
  held: number;
  /** Waiting reads that were read with other columns: their file has to be imported again. */
  otherColumns: number;
  /** "As the file says", but the file did not say: the direction was taken in turn. */
  guessed: number;
  /** Days that would be left without a check-out, or with two arrivals in a row. */
  problems: { date: string; name: string; employeeCode: string; kind: DayProblemKind }[];
  people: {
    deviceUserId: string;
    name: string;
    employeeCode: string;
    reads: number;
    samples: ReadSample[];
  }[];
  /** Days already worked out that get new punches and are worked out again. */
  daysChanging: number;
  /** Days with no record yet. */
  daysNew: number;
  from: string | null;
  to: string | null;
  /** The zone the device's clock is taken to keep. */
  timeZone: string;
  /** A second read close to the person's own web or phone punch: the same event. */
  nearPunch: number;
  /** How many such reads there are, beyond the ones listed. */
  droppedTotal: number;
  /** Reads taken as a second read of the same event: they are never offered again. */
  dropped: {
    name: string;
    employeeCode: string;
    date: string;
    time: string;
    why: 'near' | 'repeat';
  }[];
  /** Reads a second person rejected: no import takes them until they are released. */
  rejected: { by: string; on: string; reads: number }[];
  /** Reads that wait for a second person, and why. */
  toConfirm: number;
  ownReads: number;
  /** Days with punches or a decision of their own, whose added reads wait for a second person. */
  touchedDays: number;
  /** Reads older than the company's limit, which therefore wait for a second person. */
  oldReads: number;
  olderThanDays: number;
  /** Of those, the days that would come out worse. */
  worse: {
    date: string;
    name: string;
    employeeCode: string;
    before: string;
    after: string;
  }[];
  /** Waiting reads already sent to a second person. */
  pending: number;
  /** What this plan would do, in one value. */
  fingerprint: string;
}

type Outcome = 'import' | 'repeat' | 'near' | 'future' | 'pending' | WaitingReason;

interface Candidate {
  line: number;
  userId: string;
  at: Date;
  direction: 'in' | 'out' | null;
  state: string | null;
  columns: string;
  writtenAs: string;
  /** The kept read this is, when an earlier import carried it. */
  keptId: string | null;
  deviceDate: string;
  personId?: string;
  workDate?: string;
  outcome?: Outcome;
  /** The direction the punch takes. */
  as?: 'in' | 'out';
  /** Who rejected the kept read, and when. */
  refusal?: { by: string | null; at: Date };
  /** Why the kept read needs a second person whoever runs it. */
  prior?: 'own' | 'rejected';
}

export interface RecomputeOutcome {
  /** Days of the imported punches that were not worked out (no policy, no seat, or closed). */
  skipped: number;
  /** Worked off days whose holiday-work claim could not be raised. */
  unraised: number;
}

interface Plan {
  device: DeviceRow;
  candidates: Candidate[];
  report: DeviceImportReport;
}

type KeptLine = typeof attendanceDeviceLines.$inferSelect;

const instantOf = (read: { date: string; time: string }, timeZone: string): Date =>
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

const localTime = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);

const chunks = <T>(list: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

/** What a kept read carries with it through every later run. */
const priorOf = (line: KeptLine): Pick<Candidate, 'prior'> =>
  line.waitingReason === 'own' || line.waitingReason === 'rejected'
    ? { prior: line.waitingReason }
    : {};

/** A kept read that a second person holds, or has rejected: no plan takes it. */
function heldBy(line: KeptLine): Pick<Candidate, 'outcome' | 'refusal'> {
  if (line.rejectedAt)
    return { outcome: 'rejected', refusal: { by: line.rejectedBy, at: line.rejectedAt } };
  return line.confirmationId ? { outcome: 'pending' } : {};
}

/**
 * A waiting read under the settings the device has now: its date and time are read again from the
 * text as written, in the zone the device now keeps, and its direction from the state cell. One
 * that was read from other columns cannot be worked out again and waits for its file.
 */
function fromKept(format: LogFormat, timeZone: string, line: KeptLine): Candidate {
  const again = line.columns === columnsOf(format) && readWrittenAs(format, line.writtenAs);
  const at = again ? instantOf(again, timeZone) : line.occurredAt;
  return {
    line: line.lineNo,
    userId: line.deviceUserId,
    at,
    direction: again ? directionOf(format, line.state) : (line.direction as 'in' | 'out' | null),
    state: line.state,
    columns: line.columns,
    writtenAs: line.writtenAs,
    keptId: line.id,
    deviceDate: again ? again.date : localDate(line.occurredAt, timeZone),
    ...(!again && !line.rejectedAt && !line.confirmationId
      ? { outcome: 'columns' as const }
      : heldBy(line)),
    ...priorOf(line),
  };
}

const waitingLines = (s: ScopedSession, device: DeviceRow) =>
  s.tx
    .select()
    .from(attendanceDeviceLines)
    .where(
      and(
        eq(attendanceDeviceLines.orgId, s.actor.orgId),
        eq(attendanceDeviceLines.deviceId, device.id),
        eq(attendanceDeviceLines.status, 'waiting'),
      ),
    )
    .orderBy(asc(attendanceDeviceLines.occurredAt), asc(attendanceDeviceLines.id))
    .limit(LOG_LIMITS.lines);

/**
 * The reads of the file that no earlier import has dealt with, with the waiting reads of the same
 * people and days (a morning file completes a day whose evening is waiting).
 */
async function fromFile(
  s: ScopedSession,
  device: DeviceRow,
  format: LogFormat,
  bytes: Uint8Array,
): Promise<{
  candidates: Candidate[];
  rows: number;
  already: number;
  repeats: number;
  unreadable: LogProblem[];
}> {
  if (bytes.length > LOG_LIMITS.bytes)
    throw new ValidationError('errors.attendance.deviceFileTooLarge');
  const parsed = parseDeviceLog(format, new TextDecoder().decode(bytes));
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
      state: read.state,
      columns: columnsOf(format),
      writtenAs: read.writtenAs,
      keptId: null,
      deviceDate: read.date,
    });
  }
  const read = [...seen.values()];
  const times = read.map((c) => c.at.getTime());
  const kept: KeptLine[] = [];
  const users = [...new Set(read.map((c) => c.userId))];
  for (const part of chunks(users, 500))
    kept.push(
      ...(await s.tx
        .select()
        .from(attendanceDeviceLines)
        .where(
          and(
            eq(attendanceDeviceLines.orgId, s.actor.orgId),
            eq(attendanceDeviceLines.deviceId, device.id),
            inArray(attendanceDeviceLines.deviceUserId, part),
          ),
        )),
    );
  // The same text is the same read, whatever instant the settings now make of it; the same
  // instant is too, however another file wrote it.
  const byText = new Map(kept.map((k) => [`${k.deviceUserId}|${k.writtenAs}`, k]));
  const byTime = new Map(kept.map((k) => [`${k.deviceUserId}|${k.occurredAt.getTime()}`, k]));
  // A rejected read stays rejected however another export writes it, with seconds or without.
  const minute = (userId: string, when: Date) => `${userId}|${Math.floor(when.getTime() / 60_000)}`;
  const refused = new Map(
    kept.filter((k) => k.rejectedAt).map((k) => [minute(k.deviceUserId, k.occurredAt), k]),
  );
  let already = 0;
  const candidates: Candidate[] = [];
  const used = new Set<string>();
  for (const [key, candidate] of seen) {
    const was =
      byText.get(`${candidate.userId}|${candidate.writtenAs}`) ??
      byTime.get(key) ??
      refused.get(minute(candidate.userId, candidate.at));
    if (!was) candidates.push(candidate);
    // A discarded read was never used: the file that carries it again takes it up.
    else if (was.status !== 'waiting' && was.status !== 'discarded') already += 1;
    else if (!used.has(was.id)) {
      used.add(was.id);
      // The kept text stays the read's own; the file's reading of it is the current one.
      candidates.push({
        ...candidate,
        writtenAs: was.writtenAs,
        keptId: was.id,
        ...heldBy(was),
        ...priorOf(was),
      });
    } else repeats += 1;
  }
  const first = addDays(
    localDate(new Date(times.reduce((a, b) => Math.min(a, b))), device.timeZone),
    -1,
  );
  const last = addDays(
    localDate(new Date(times.reduce((a, b) => Math.max(a, b))), device.timeZone),
    1,
  );
  const days = new Set(read.map((c) => `${c.userId}|${c.deviceDate}`));
  for (const line of kept) {
    if (line.status !== 'waiting' || used.has(line.id)) continue;
    const candidate = fromKept(format, device.timeZone, line);
    if (candidate.outcome || candidate.deviceDate < first || candidate.deviceDate > last) continue;
    if (days.has(`${candidate.userId}|${candidate.deviceDate}`)) candidates.push(candidate);
  }
  return { candidates, rows: parsed.lines, already, repeats, unreadable: parsed.problems };
}

interface Entry {
  ms: number;
  direction: 'in' | 'out';
  date: string;
  /** A web or phone punch: the person's own, not a device read. */
  own?: boolean;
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

/** A day that would not hold together: it ends on an arrival, or two arrivals follow each other. */
function problemOf(day: readonly Entry[], running: boolean): DayProblemKind | null {
  if (day.some((e, i) => e.direction === 'in' && day[i + 1]?.direction === 'in'))
    return 'twoArrivals';
  return !running && day.at(-1)?.direction === 'in' ? 'noCheckOut' : null;
}

interface DayProblem {
  personId: string;
  date: string;
  kind: DayProblemKind;
}

/** Decides what each read becomes. Writes nothing. */
async function resolve(
  s: ScopedSession,
  device: DeviceRow,
  candidates: Candidate[],
  at: Date,
  holdOpenDays: boolean,
  /** The importer's own person: their reads are never taken by their own import. */
  importer: string | null,
): Promise<{ problems: DayProblem[]; punched: Set<string> }> {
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
    if (c.outcome) continue;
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
    else c.outcome = 'unmatched';
  }
  const ids = [...new Set(candidates.flatMap((c) => (c.personId ? [c.personId] : [])))];
  const inScope = await peopleInScope(s, ids, p['attendance.device.import']);
  for (const c of candidates) {
    if (c.outcome) continue;
    if (c.personId === importer) c.outcome = 'own';
    else if (!inScope.has(c.personId!)) c.outcome = 'outsideAccess';
  }
  // The importer's own reads get their day too: it is kept with them, so that a rejected one
  // marks its day.
  const dated = candidates.filter((c) => !c.outcome || c.outcome === 'own');
  if (dated.length === 0) return { problems: [], punched: new Set() };
  const people = [...new Set(dated.map((c) => c.personId!))];
  const dates = dated.map((c) => c.deviceDate).sort();
  const from = addDays(dates[0]!, -2);
  const to = addDays(dates.at(-1)!, 2);
  const trusted = trustedSession(s);
  const timeZone = await orgTimeZone(s);
  const directory = await loadDirectory(trusted, people, addDays(from, -1), addDays(to, 1));
  for (const c of dated) {
    const day = owningDayIn(directory, timeZone, c.personId!, c.at);
    c.workDate = day.date;
    if (!day.seated && !c.outcome) c.outcome = 'noEmployment';
  }
  const seated = dated.filter((c) => !c.outcome);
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
  const punched = new Set<string>();
  for (const punch of existing) {
    const day = owningDayIn(directory, timeZone, punch.personId, punch.at).date;
    punched.add(dayKey(punch.personId, day));
    if (punch.source === 'system') continue;
    listOf(punch.personId).push({
      ms: punch.at.getTime(),
      direction: punch.direction as 'in' | 'out',
      date: day,
      own: punch.source === 'web' || punch.source === 'phone',
    });
  }
  const near = device.otherPunchSeconds * 1000;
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
    // The same event tapped twice: not when the file says this one went the other way, whichever
    // rule names the directions (a departure dropped here is never offered again).
    const otherWay = (e: Entry) => c.direction !== null && e.direction !== c.direction;
    if (list.some((e) => e.own && Math.abs(e.ms - ms) <= near && !otherWay(e))) {
      c.outcome = 'near';
      continue;
    }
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
  // The days the new punches leave: listed, and kept waiting when the importer asks.
  const today = localDate(at, timeZone);
  const problems: DayProblem[] = [];
  const looked = new Set<string>();
  for (const c of inOrder) {
    if (c.outcome !== 'import') continue;
    const key = dayKey(c.personId!, c.workDate!);
    if (looked.has(key)) continue;
    looked.add(key);
    const day = listOf(c.personId!).filter((e) => e.date === c.workDate);
    const kind = problemOf(day, c.workDate! >= today);
    if (!kind) continue;
    problems.push({ personId: c.personId!, date: c.workDate!, kind });
    if (!holdOpenDays) continue;
    for (const other of inOrder)
      if (other.outcome === 'import' && dayKey(other.personId!, other.workDate!) === key)
        other.outcome = 'held';
  }
  return { problems, punched };
}

/** The person behind the signed-in login, if any. */
async function importerPerson(s: ScopedSession): Promise<string | null> {
  if (!s.actor.userId) return null;
  const [row] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)));
  return row?.id ?? null;
}

/**
 * The kept reads that the person they are about brought in themself: their own, whoever runs them
 * now, and also when the id was matched to them only afterwards.
 */
async function sentByTheirOwn(
  s: ScopedSession,
  candidates: readonly Candidate[],
): Promise<Set<string>> {
  const out = new Set<string>();
  for (const part of chunks(
    candidates.filter((c) => c.keptId),
    500,
  )) {
    const rows = await s.tx
      .select({ lineId: attendanceDeviceLines.id, personId: people.id })
      .from(attendanceDeviceLines)
      .innerJoin(
        attendanceDeviceImports,
        eq(attendanceDeviceImports.id, attendanceDeviceLines.importId),
      )
      .innerJoin(
        people,
        and(
          eq(people.orgId, attendanceDeviceLines.orgId),
          eq(people.userId, attendanceDeviceImports.importedBy),
        ),
      )
      .where(
        inArray(
          attendanceDeviceLines.id,
          part.map((c) => c.keptId!),
        ),
      );
    const sender = new Map(rows.map((r) => [r.lineId, r.personId]));
    for (const c of part) if (sender.get(c.keptId!) === c.personId) out.add(c.keptId!);
  }
  return out;
}

/** The rejected reads of a plan, by who rejected them and on which day. */
async function refusals(
  s: ScopedSession,
  candidates: readonly Candidate[],
  timeZone: string,
): Promise<DeviceImportReport['rejected']> {
  if (candidates.length === 0) return [];
  const ids = [...new Set(candidates.flatMap((c) => (c.refusal?.by ? [c.refusal.by] : [])))];
  const names = new Map<string, string>(
    ids.length === 0
      ? []
      : (
          await s.tx
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, ids)))
        ).map((u) => [u.id, u.name] as const),
  );
  const found = new Map<string, { by: string; on: string; reads: number }>();
  for (const c of candidates) {
    const by = names.get(c.refusal?.by ?? '') ?? '';
    const on = businessDate(timeZone, c.refusal!.at);
    const row = found.get(`${by}|${on}`) ?? { by, on, reads: 0 };
    row.reads += 1;
    found.set(`${by}|${on}`, row);
  }
  return [...found.values()].sort((a, b) => a.on.localeCompare(b.on) || a.by.localeCompare(b.by));
}

/** `confirming`: the reads an earlier import left for a second person, taken by that person. */
async function plan(
  s: ScopedSession,
  input: DeviceImportInput,
  at: Date,
  confirming?: string,
): Promise<Plan> {
  const device = await s.get(importableDevicesResource, input.deviceId);
  if (!device.active) throw new ConflictError('errors.attendance.deviceInactive');
  const format = logFormatSchema.parse(device.definition);
  let candidates: Candidate[];
  let rows: number;
  let already = 0;
  let inFile = 0;
  let unreadable: LogProblem[] = [];
  if (confirming) {
    candidates = (await waitingLines(s, device))
      .filter((line) => line.confirmationId === confirming)
      .map((line) => fromKept(format, device.timeZone, { ...line, confirmationId: null }));
    rows = candidates.length;
  } else if (input.file) {
    const read = await fromFile(s, device, format, input.file.bytes);
    ({ candidates, rows, already, unreadable } = read);
    inFile = read.repeats;
  } else {
    candidates = (await waitingLines(s, device)).map((line) =>
      fromKept(format, device.timeZone, line),
    );
    rows = candidates.length;
  }
  const { problems, punched } = await resolve(
    s,
    device,
    candidates,
    at,
    input.holdOpenDays ?? false,
    await importerPerson(s),
  );
  // Which person-days need a second person. Straight in: a day with no punch of any source and
  // nothing decided, not long past, although it was worked out as absent. What is added to any
  // other day waits, whatever it would do to the status: comparing before and after can be beaten
  // (a read that changes nothing today lets the automatic check-out change it tonight).
  const ready = candidates.filter((c) => c.outcome === 'import');
  const effects = await dayEffects(
    s,
    ready.map((c) => ({
      personId: c.personId!,
      workDate: c.workDate!,
      at: c.at,
      direction: c.as!,
    })),
    at,
  );
  const keyOf = (c: Candidate) => dayKey(c.personId!, c.workDate!);
  const decided = await decidedDays(
    trustedSession(s),
    ready.map((c) => ({ personId: c.personId!, date: c.workDate! })),
  );
  const rank = (status: string | null) => (status === null ? 0 : statusRank(status));
  // Worse: a lower status, or, on a day somebody had punched, a late mark or fewer hours at the
  // same status. An empty day that gets a late arrival is not worse than being absent.
  const worse = effects.filter(
    (e) =>
      e.before !== null &&
      (rank(e.after) < rank(e.before) ||
        (punched.has(dayKey(e.personId, e.date)) && (e.later || e.shorter))),
  );
  const worseKeys = new Set(worse.map((e) => dayKey(e.personId, e.date)));
  const policy = await devicePolicy(s);
  // A company may let reads join a punched day; a day that would come out worse still waits.
  const touched = new Set(
    ready
      .map(keyOf)
      .filter(
        (key) =>
          decided.has(key) ||
          (punched.has(key) && (policy.confirmPunchedDays || worseKeys.has(key))),
      ),
  );
  const olderThanDays = policy.confirmOlderThanDays;
  const oldest = addDays(localDate(at, await orgTimeZone(s)), -olderThanDays);
  const old = ready.filter((c) => c.workDate! < oldest);
  if (!confirming) {
    const theirs = await sentByTheirOwn(s, ready);
    const marked = ready.filter((c) => c.prior || (c.keptId && theirs.has(c.keptId)));
    const wait = new Set([...touched, ...old.map(keyOf), ...marked.map(keyOf)]);
    for (const c of ready) if (wait.has(keyOf(c))) c.outcome = 'confirm';
  }
  const of = (outcome: Outcome) => candidates.filter((c) => c.outcome === outcome);
  // Those that will be punches now, and those that will be once someone confirms them.
  const imports = candidates.filter((c) => c.outcome === 'import' || c.outcome === 'confirm');
  const unknown = new Map<string, number>();
  for (const c of of('unmatched')) unknown.set(c.userId, (unknown.get(c.userId) ?? 0) + 1);
  const closed = of('closed');
  const byUser = new Map<string, { personId: string; reads: Candidate[] }>();
  for (const c of imports) {
    const row = byUser.get(c.userId) ?? { personId: c.personId!, reads: [] };
    row.reads.push(c);
    byUser.set(c.userId, row);
  }
  const dropped = candidates.filter((c) => c.outcome === 'near' || c.outcome === 'repeat');
  const listed = dropped.slice(0, DROPPED_LISTED);
  const labels = await personLabels(s, [
    ...listed.flatMap((c) => (c.personId ? [c.personId] : [])),
    ...[...byUser.values()].map((x) => x.personId),
    ...problems.map((x) => x.personId),
    ...worse.map((x) => x.personId),
  ]);
  const label = (personId: string) => labels.get(personId) ?? { name: '', employeeCode: '' };
  const orgZone = await orgTimeZone(s);
  const sample = (c: Candidate): ReadSample => ({
    written: c.writtenAs,
    date: localDate(c.at, orgZone),
    time: localTime(c.at, orgZone),
    direction: c.as!,
  });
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
  const fingerprint = createHash('sha256')
    .update(
      [
        ...candidates.map(
          (c) => `${c.userId}|${c.at.getTime()}|${c.outcome}|${c.as ?? ''}|${c.personId ?? ''}`,
        ),
        ...effects.map((e) => `${e.personId}|${e.date}|${e.before}|${e.after}`),
      ]
        .sort()
        .join('\n'),
    )
    .digest('hex');
  return {
    device,
    candidates,
    report: {
      rows,
      unreadable: unreadable.slice(0, 50),
      unreadableCount: unreadable.length,
      toImport: of('import').length,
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
      later: of('later').length,
      held: of('held').length,
      otherColumns: of('columns').length,
      guessed:
        device.directionRule === 'file' ? imports.filter((c) => c.direction === null).length : 0,
      problems: problems
        .map((x) => ({ date: x.date, kind: x.kind, ...label(x.personId) }))
        .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name)),
      people: [...byUser]
        .map(([deviceUserId, x]) => {
          const inOrder = [...x.reads].sort((a, b) => a.at.getTime() - b.at.getTime());
          // The first two and the last: enough to see a wrong zone, day order or direction.
          const shown = inOrder.length > 3 ? [...inOrder.slice(0, 2), inOrder.at(-1)!] : inOrder;
          return {
            deviceUserId,
            reads: x.reads.length,
            ...label(x.personId),
            samples: shown.map(sample),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
      daysChanging: changing,
      daysNew: days.size - changing,
      from: seenDates[0] ?? null,
      to: seenDates.at(-1) ?? null,
      timeZone: device.timeZone,
      nearPunch: of('near').length,
      droppedTotal: dropped.length,
      dropped: listed
        .map((c) => ({
          ...label(c.personId ?? ''),
          date: localDate(c.at, orgZone),
          time: localTime(c.at, orgZone),
          why: c.outcome as 'near' | 'repeat',
        }))
        .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`)),
      rejected: await refusals(s, of('rejected'), orgZone),
      toConfirm: of('confirm').length + of('own').length,
      ownReads: of('own').length,
      touchedDays: touched.size,
      oldReads: old.length,
      olderThanDays,
      worse: worse
        .map((x) => ({
          date: x.date,
          before: x.before!,
          after: x.after ?? 'absent',
          ...label(x.personId),
        }))
        .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name)),
      pending: of('pending').length,
      fingerprint,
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

/**
 * Writes what a plan decided: punches for what goes in, and each kept read left saying why not.
 * `maker` is whose punches they are; the audit names the person acting.
 */
async function writeReads(
  s: ScopedSession,
  device: DeviceRow,
  candidates: readonly Candidate[],
  run: {
    importId: string;
    maker: string;
    at: Date;
    /** The second-person request a held read waits for. */
    awaiting?: (c: Candidate) => string;
  },
): Promise<RecomputeOutcome> {
  const { importId, maker, at, awaiting } = run;
  const trusted = trustedSession(s);
  /** What the current settings make of a read; a read from other columns is left as it was. */
  const reading = (c: Candidate) => ({
    occurredAt: c.at,
    direction: c.direction,
    state: c.state,
    columns: c.columns,
  });
  const newLine = (c: Candidate, id: string) => ({
    id,
    orgId: s.actor.orgId,
    deviceId: device.id,
    importId,
    lineNo: c.line,
    deviceUserId: c.userId,
    writtenAs: c.writtenAs,
    ...reading(c),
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
        createdBy: maker,
      },
      { auditAs: s, from: { importId, line: c.line } },
    );
    const used = {
      status: 'imported',
      punchId: punch.id,
      workDate: c.workDate!,
      waitingReason: null,
      confirmationId: null,
    };
    if (c.keptId)
      await s.tx
        .update(attendanceDeviceLines)
        .set({ ...reading(c), ...used })
        .where(eq(attendanceDeviceLines.id, c.keptId));
    else await s.tx.insert(attendanceDeviceLines).values({ ...newLine(c, lineId), ...used });
    let dayPeople = touched.get(c.workDate!);
    if (!dayPeople) touched.set(c.workDate!, (dayPeople = new Set()));
    dayPeople.add(c.personId!);
  }
  // Reads kept before that are still no punch: a repeat is finished, the rest say why they wait.
  const waits = (c: Candidate) => ({
    status: 'waiting',
    waitingReason: c.prior ?? c.outcome ?? null,
    confirmationId: c.outcome === 'confirm' || c.outcome === 'own' ? (awaiting?.(c) ?? null) : null,
    // The day it is about: a rejected read makes that day one a second person looks at.
    ...(c.workDate ? { workDate: c.workDate } : {}),
  });
  const repeated = (c: Candidate) => c.outcome === 'repeat' || c.outcome === 'near';
  for (const c of candidates) {
    // What waits for a second person, or was rejected by one, is left as it is.
    if (!c.keptId || c.outcome === 'import') continue;
    if (c.outcome === 'pending' || c.outcome === 'rejected') continue;
    await s.tx
      .update(attendanceDeviceLines)
      .set(
        c.outcome === 'columns' || c.outcome === 'future'
          ? { status: 'waiting', waitingReason: c.prior ?? c.outcome, confirmationId: null }
          : repeated(c)
            ? { ...reading(c), status: 'repeat', waitingReason: null, confirmationId: null }
            : { ...reading(c), ...waits(c) },
      )
      .where(eq(attendanceDeviceLines.id, c.keptId));
  }
  // New reads that are no punch. A time still to come is not kept at all.
  const others = candidates.filter(
    (c) => !c.keptId && c.outcome !== 'import' && c.outcome !== 'future',
  );
  for (const part of chunks(others, 500))
    await s.tx.insert(attendanceDeviceLines).values(
      part.map((c) => ({
        ...newLine(c, randomUUID()),
        ...(repeated(c) ? { status: 'repeat', workDate: c.workDate ?? null } : waits(c)),
      })),
    );

  // What the day computation itself could not do is said, not dropped.
  const recompute: RecomputeOutcome = { skipped: 0, unraised: 0 };
  for (const [date, ids] of [...touched].sort(([a], [b]) => a.localeCompare(b))) {
    const done = await recomputeDays(trusted, {
      personIds: [...ids],
      from: date,
      to: date,
      now: at,
    });
    recompute.skipped += done.skipped;
    recompute.unraised += done.unraised;
  }
  return recompute;
}

/** Imports take turns, so two never decide from the same punches. */
const takeTurn = (s: ScopedSession) =>
  s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`attendance:device-import:${s.actor.orgId}`}))`,
  );

/** What became of the reads an import left for a second person. */
export interface ConfirmationAsked {
  requests: number;
  /** Reads in a request nobody can decide as things stand, and whether anybody holds the role. */
  stuck: { reads: number; noHrAdministrator: boolean } | null;
}

/**
 * Sends the held reads for confirmation: the site's in one request, and each possible approver's own
 * in one of their own, because a person cannot decide a request holding their own day and theirs
 * must not hold up everyone else's.
 */
async function askForConfirmation(
  s: ScopedSession,
  device: DeviceRow,
  held: readonly Candidate[],
  importId: string,
): Promise<{
  awaiting: (c: Candidate) => string;
  submit: () => Promise<ConfirmationAsked>;
}> {
  const approvers = await confirmers(
    s,
    held.map((c) => c.personId!),
  );
  // The importer can decide none of them anyway: their own reads go with the rest.
  const own = (c: Candidate) => {
    const approver = approvers.get(c.personId!);
    return approver && approver.userId !== s.actor.userId ? approver : null;
  };
  const batches = new Map<string, { id: string; name: string | null; reads: number }>();
  const keyOf = (c: Candidate) => (own(c) ? c.personId! : '');
  for (const c of held) {
    const key = keyOf(c);
    const batch = batches.get(key) ?? {
      id: key ? randomUUID() : importId,
      name: own(c)?.name ?? null,
      reads: 0,
    };
    batch.reads += 1;
    batches.set(key, batch);
  }
  return {
    awaiting: (c) => batches.get(keyOf(c))!.id,
    // After the reads are written: who may decide is read from them.
    submit: async () => {
      let stuck = 0;
      for (const batch of batches.values()) {
        const request = await submitForApproval(s, {
          entityType: DEVICE_IMPORT_APPROVAL,
          entityId: batch.id,
          makerId: s.actor.userId!,
          title: `Device reads to confirm: ${device.name}${batch.name ? ` (${batch.name})` : ''}`,
          facts: {
            legalEntityId: device.legalEntityId,
            importId,
            // Whose own reads the request holds, when it is one person's.
            ...(batch.name ? { about: batch.name } : {}),
          },
        });
        const [assigned] = await s.tx
          .select({ id: approvalAssignments.id })
          .from(approvalAssignments)
          .where(
            and(
              eq(approvalAssignments.requestId, request.id),
              eq(approvalAssignments.status, 'pending'),
            ),
          )
          .limit(1);
        if (!assigned) stuck += batch.reads;
      }
      return {
        requests: batches.size,
        stuck: stuck ? { reads: stuck, noHrAdministrator: !(await hasHrAdministrator(s)) } : null,
      };
    },
  };
}

export async function runDeviceImport(
  s: ScopedSession,
  input: DeviceImportInput,
  options: { now?: Date } = {},
): Promise<
  DeviceImportReport & {
    importId: string;
    recompute: RecomputeOutcome;
    confirmation: ConfirmationAsked | null;
  }
> {
  const at = options.now ?? clockNow();
  await takeTurn(s);
  const { device, candidates, report } = await plan(s, input, at);
  if (input.expect && input.expect !== report.fingerprint)
    throw new ConflictError('errors.attendance.devicePlanChanged');
  // The bytes as they came, so the recorded hash is the file's own.
  const sha256 = input.file ? createHash('sha256').update(input.file.bytes).digest('hex') : null;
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
    held: report.held,
    nearPunch: report.nearPunch,
    rejected: report.rejected.reduce((n, x) => n + x.reads, 0),
    toConfirm: report.toConfirm,
    otherColumns: report.otherColumns,
    guessed: report.guessed,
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

  const held = candidates.filter((c) => c.outcome === 'confirm' || c.outcome === 'own');
  const asked = held.length > 0 ? await askForConfirmation(s, device, held, importId) : null;
  const recompute = await writeReads(s, device, candidates, {
    importId,
    maker: s.actor.userId!,
    at,
    ...(asked ? { awaiting: asked.awaiting } : {}),
  });
  const confirmation = asked ? await asked.submit() : null;

  await s.audit({
    action: input.file ? 'attendance.device.imported' : 'attendance.device.rerun',
    entityType: DEVICE_AUDIT.import,
    entityId: importId,
    metadata: { deviceId: device.id, ...counts, ...recompute, ...(sha256 ? { sha256 } : {}) },
  });
  return { ...report, importId, recompute, confirmation };
}

/** What the audit trail records each time a second person is shown a waiting import. */
const VIEWED = 'attendance.device.confirmation_viewed';

/**
 * The dry run of the reads an import left for a second person, as that person would take them. That
 * they were shown it, and what it said, is recorded: approving is checked against it.
 */
export async function previewConfirmation(
  s: ScopedSession,
  input: { deviceId: string; confirmationId: string },
  options: { now?: Date } = {},
): Promise<DeviceImportReport> {
  const { report } = await plan(
    s,
    { deviceId: input.deviceId },
    options.now ?? clockNow(),
    input.confirmationId,
  );
  await s.audit({
    action: VIEWED,
    entityType: DEVICE_AUDIT.import,
    entityId: input.confirmationId,
    metadata: { fingerprint: report.fingerprint },
  });
  return report;
}

/**
 * Refuses an approval unless the approver has been shown what would go in and it is still so: a
 * match changed, a period closed or another import in between would otherwise go in unseen.
 */
export async function assertPlanAsShown(
  s: ScopedSession,
  input: { deviceId: string; confirmationId: string },
  options: { now?: Date } = {},
): Promise<void> {
  // Held until the decision commits, so nothing moves between this and the write.
  await takeTurn(s);
  const [seen] = await s.tx
    .select({ metadata: auditLog.metadata })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, s.actor.orgId),
        eq(auditLog.action, VIEWED),
        eq(auditLog.entityId, input.confirmationId),
        eq(auditLog.actorUserId, s.actor.userId!),
      ),
    )
    .orderBy(desc(auditLog.seq))
    .limit(1);
  if (!seen) throw new ValidationError('errors.attendance.deviceLookFirst');
  const { report } = await plan(
    s,
    { deviceId: input.deviceId },
    options.now ?? clockNow(),
    input.confirmationId,
  );
  if ((seen.metadata as Record<string, unknown>).fingerprint !== report.fingerprint)
    throw new ConflictError('errors.attendance.deviceChanged');
}

/**
 * The second person's confirmation: the reads are decided again under today's settings and taken
 * as the importer's punches. The approver's own stay waiting, for yet another person. What did not
 * go in is recorded and told to both, so "approved" never stands for reads that were left out.
 */
export async function confirmReads(
  s: ScopedSession,
  input: { deviceId: string; importId: string; confirmationId: string; maker: string },
  options: { now?: Date } = {},
): Promise<ConfirmationOutcome> {
  const at = options.now ?? clockNow();
  await takeTurn(s);
  const { device, candidates, report } = await plan(
    s,
    { deviceId: input.deviceId },
    at,
    input.confirmationId,
  );
  const recompute = await writeReads(s, device, candidates, {
    importId: input.importId,
    maker: input.maker,
    at,
  });
  const taken: (Outcome | undefined)[] = ['import', 'repeat', 'near'];
  const outcome: ConfirmationOutcome = {
    imported: report.toImport,
    waiting: candidates.filter((c) => !taken.includes(c.outcome)).length,
    repeats: candidates.filter((c) => c.outcome === 'repeat' || c.outcome === 'near').length,
    ...recompute,
  };
  await s.audit({
    action: CONFIRMED,
    entityType: DEVICE_AUDIT.import,
    entityId: input.importId,
    metadata: {
      deviceId: device.id,
      confirmationId: input.confirmationId,
      touchedDays: report.touchedDays,
      ...outcome,
    },
  });
  await notify(trustedSession(s), {
    event: attendanceEvents.deviceReadsConfirmed,
    recipients: [...new Set([input.maker, s.actor.userId!])],
    vars: {
      device: device.name,
      imported: String(outcome.imported),
      waiting: String(outcome.waiting),
      failed: String(outcome.skipped + outcome.unraised),
    },
    link: { path: `/staff/attendance/devices/${device.id}` },
  });
  return outcome;
}
