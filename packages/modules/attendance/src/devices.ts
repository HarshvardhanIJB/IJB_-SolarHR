import { and, asc, desc, eq, inArray, isNull, notInArray, or, sql } from '@solarhr/db/orm';
import {
  approvalAssignments,
  approvalRequests,
  auditLog,
  attendanceDeviceImports,
  attendanceDeviceLines,
  attendanceDevices,
  attendanceDeviceUsers,
  attendancePunches,
  employmentDetails,
  employments,
  locations,
  people,
  users,
} from '@solarhr/db';
import {
  businessDate,
  ConflictError,
  defineResource,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { listDirectory, personCondition } from '@solarhr/module-people';
import { loadDirectory, orgTimeZone, trustedSession } from './compute';
import { owningDayIn } from './device-days';
import { hasHrAdministrator } from './device-people';
import { addDays, dayStartMs } from './engine';
import { attendancePermissions as p } from './permissions';
import { logFormatSchema, normaliseUserId, type LogFormat } from './pure/device-log';

/*
 * The register of biometric devices (WP-63a, INT-05): where each stands, the clock it keeps, how
 * its log file is read, and which employee each of its user ids stands for. A device belongs to a
 * legal entity through its site; who may see, manage or import for it follows that entity, and the
 * people a device's user ids may stand for follow the caller's person scope.
 */

/** The approval a second person gives before reads change days already worked out. */
export const DEVICE_IMPORT_APPROVAL = 'attendance.device_import';

/** The audit action a confirmation records its outcome under. */
export const DEVICE_CONFIRMED = 'attendance.device.confirmed';

/** What a confirmation did with the reads it was asked about. */
export interface ConfirmationOutcome {
  imported: number;
  /** Still not punches: unmatched, outside the approver's access, closed and so on. */
  waiting: number;
  repeats: number;
  /** Days not worked out, and holiday-work claims not raised. */
  skipped: number;
  unraised: number;
}

export const DEVICE_AUDIT = {
  device: 'attendance.device',
  user: 'attendance.device_user',
  import: 'attendance.device_import',
} as const;

const scope = { entity: attendanceDevices.legalEntityId };

export const devicesResource = defineResource({
  type: DEVICE_AUDIT.device,
  table: attendanceDevices,
  permissions: {
    read: p['attendance.device.read'],
    create: p['attendance.device.manage'],
    update: p['attendance.device.manage'],
    delete: p['attendance.device.manage'],
  },
  scope,
});

/** The devices a caller may bring punches in from: the import right's own scope. */
export const importableDevicesResource = defineResource({
  type: DEVICE_AUDIT.device,
  table: attendanceDevices,
  permissions: {
    read: p['attendance.device.import'],
    create: p['attendance.device.manage'],
    update: p['attendance.device.manage'],
    delete: p['attendance.device.manage'],
  },
  scope,
});

export type DeviceRow = typeof attendanceDevices.$inferSelect;

export interface DeviceView {
  id: string;
  name: string;
  locationId: string;
  location: string;
  timeZone: string;
  format: string;
  definition: LogFormat;
  directionRule: 'file' | 'alternate' | 'first_last';
  repeatSeconds: number;
  otherPunchSeconds: number;
  active: boolean;
  /** Reads kept that are not punches yet. */
  waiting: number;
  /** Of those, reads taken from another user-id column than the device now reads: never matched. */
  stale: number;
  /** The organisation's date of the last import. */
  lastImportOn: string | null;
  /** The latest day any imported log reached. */
  lastReadOn: string | null;
  canManage: boolean;
  canImport: boolean;
}

/**
 * A waiting read that may be cleared: not with a second person, not rejected, and not one that says
 * it was the sender's own or was rejected once, which goes on holding its day.
 */
const freeToDiscard = and(
  eq(attendanceDeviceLines.status, 'waiting'),
  isNull(attendanceDeviceLines.confirmationId),
  isNull(attendanceDeviceLines.rejectedAt),
  or(
    isNull(attendanceDeviceLines.waitingReason),
    notInArray(attendanceDeviceLines.waitingReason, ['own', 'rejected']),
  ),
);

async function views(s: ScopedSession, rows: readonly DeviceRow[]): Promise<DeviceView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const sites = await s.tx
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(eq(locations.orgId, s.actor.orgId));
  const names = new Map(sites.map((x) => [x.id, x.name]));
  const waiting = await s.tx
    .select({ deviceId: attendanceDeviceLines.deviceId, n: sql<number>`count(*)::int` })
    .from(attendanceDeviceLines)
    .where(
      and(
        eq(attendanceDeviceLines.orgId, s.actor.orgId),
        inArray(attendanceDeviceLines.deviceId, ids),
        eq(attendanceDeviceLines.status, 'waiting'),
      ),
    )
    .groupBy(attendanceDeviceLines.deviceId);
  const columns = await s.tx
    .select({
      deviceId: attendanceDeviceLines.deviceId,
      userColumn: sql<string>`split_part(${attendanceDeviceLines.columns}, ':', 2)`,
      n: sql<number>`count(*)::int`,
    })
    .from(attendanceDeviceLines)
    .where(
      and(
        eq(attendanceDeviceLines.orgId, s.actor.orgId),
        inArray(attendanceDeviceLines.deviceId, ids),
        freeToDiscard,
      ),
    )
    .groupBy(attendanceDeviceLines.deviceId, sql`2`);
  const last = await s.tx
    .select({
      deviceId: attendanceDeviceImports.deviceId,
      at: sql<Date>`max(${attendanceDeviceImports.importedAt})`,
      read: sql<string | null>`max(${attendanceDeviceImports.lastDate})::text`,
    })
    .from(attendanceDeviceImports)
    .where(
      and(
        eq(attendanceDeviceImports.orgId, s.actor.orgId),
        inArray(attendanceDeviceImports.deviceId, ids),
      ),
    )
    .groupBy(attendanceDeviceImports.deviceId);
  const timeZone = await orgTimeZone(s);
  const out: DeviceView[] = [];
  for (const r of rows) {
    const seen = last.find((x) => x.deviceId === r.id)?.at;
    out.push({
      id: r.id,
      name: r.name,
      locationId: r.locationId,
      location: names.get(r.locationId) ?? '',
      timeZone: r.timeZone,
      format: r.format,
      definition: logFormatSchema.parse(r.definition),
      directionRule: r.directionRule as DeviceView['directionRule'],
      repeatSeconds: r.repeatSeconds,
      otherPunchSeconds: r.otherPunchSeconds,
      active: r.active,
      waiting: waiting.find((x) => x.deviceId === r.id)?.n ?? 0,
      stale: columns
        .filter(
          (x) =>
            x.deviceId === r.id &&
            x.userColumn !== String(logFormatSchema.parse(r.definition).userColumn),
        )
        .reduce((n, x) => n + x.n, 0),
      lastImportOn: seen ? businessDate(timeZone, new Date(seen)) : null,
      lastReadOn: last.find((x) => x.deviceId === r.id)?.read ?? null,
      canManage: await s.allows(devicesResource, p['attendance.device.manage'], r),
      canImport: await s.allows(importableDevicesResource, p['attendance.device.import'], r),
    });
  }
  return out;
}

export async function listDevices(s: ScopedSession): Promise<DeviceView[]> {
  return views(s, await s.list(devicesResource, { orderBy: [asc(attendanceDevices.name)] }));
}

export async function getDevice(s: ScopedSession, deviceId: string): Promise<DeviceView> {
  const row = await s.get(devicesResource, deviceId);
  return (await views(s, [row]))[0]!;
}

/** The sites a new device may stand at: those in entities the caller may manage devices of. */
export async function deviceSites(
  s: ScopedSession,
): Promise<{ id: string; name: string; timeZone: string }[]> {
  const rows = await s.tx
    .select()
    .from(locations)
    .where(and(eq(locations.orgId, s.actor.orgId), eq(locations.active, true)))
    .orderBy(asc(locations.name));
  const timeZone = await orgTimeZone(s);
  const out: { id: string; name: string; timeZone: string }[] = [];
  for (const r of rows) {
    const may = await s.allows(devicesResource, p['attendance.device.manage'], {
      orgId: r.orgId,
      legalEntityId: r.legalEntityId,
    });
    if (may) out.push({ id: r.id, name: r.name, timeZone });
  }
  return out;
}

const knownZone = (timeZone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
};

export interface DeviceInput {
  id?: string | undefined;
  name: string;
  locationId: string;
  timeZone: string;
  format: string;
  definition: unknown;
  directionRule: 'file' | 'alternate' | 'first_last';
  repeatSeconds: number;
  /** A read this close to the person's own web or phone punch is that punch (default 300). */
  otherPunchSeconds?: number | undefined;
  active: boolean;
}

export async function saveDevice(s: ScopedSession, input: DeviceInput): Promise<DeviceView> {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 80)
    throw new ValidationError('errors.attendance.deviceName');
  if (!knownZone(input.timeZone)) throw new ValidationError('errors.attendance.deviceTimeZone');
  const otherPunchSeconds = input.otherPunchSeconds ?? 300;
  for (const seconds of [input.repeatSeconds, otherPunchSeconds])
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600)
      throw new ValidationError('errors.attendance.deviceRepeat');
  const definition = logFormatSchema.safeParse(input.definition);
  if (!definition.success) throw new ValidationError('errors.attendance.deviceFormat');
  const [site] = await s.tx
    .select()
    .from(locations)
    .where(and(eq(locations.orgId, s.actor.orgId), eq(locations.id, input.locationId)));
  if (!site) throw new NotFoundError();
  const same = await s.tx
    .select({ id: attendanceDevices.id })
    .from(attendanceDevices)
    .where(and(eq(attendanceDevices.orgId, s.actor.orgId), eq(attendanceDevices.name, name)));
  if (same.some((x) => x.id !== input.id))
    throw new ConflictError('errors.attendance.deviceNameTaken');
  const values = {
    name,
    legalEntityId: site.legalEntityId,
    locationId: site.id,
    timeZone: input.timeZone,
    format: input.format.slice(0, 40),
    definition: definition.data as unknown as Record<string, unknown>,
    directionRule: input.directionRule,
    repeatSeconds: input.repeatSeconds,
    otherPunchSeconds,
    active: input.active,
  };
  const row = input.id
    ? await s.update(devicesResource, input.id, values)
    : await s.create(devicesResource, values);
  return (await views(s, [row]))[0]!;
}

export interface PersonLabel {
  name: string;
  employeeCode: string;
}

/** Names and employee codes by person id (the caller has already decided who it may name). */
export async function personLabels(
  s: ScopedSession,
  ids: readonly string[],
): Promise<Map<string, PersonLabel>> {
  const out = new Map<string, PersonLabel>();
  if (ids.length === 0) return out;
  const rows = await s.tx
    .select({ id: people.id, name: people.fullName, code: employmentDetails.employeeCode })
    .from(people)
    .leftJoin(employments, eq(employments.personId, people.id))
    .leftJoin(employmentDetails, eq(employmentDetails.employmentId, employments.id))
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, [...new Set(ids)])))
    .orderBy(asc(employments.startDate));
  for (const r of rows)
    out.set(r.id, { name: r.name, employeeCode: r.code ?? out.get(r.id)?.employeeCode ?? '' });
  return out;
}

/** The ids among these that are in the caller's scope for `permission`. */
export async function peopleInScope(
  s: ScopedSession,
  ids: readonly string[],
  permission: string,
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(inArray(people.id, [...new Set(ids)]), await personCondition(s, permission)));
  return new Set(rows.map((r) => r.id));
}

/** The people a device user id can be mapped to by this caller. */
export async function mappablePeople(
  s: ScopedSession,
): Promise<{ personId: string; name: string; employeeCode: string }[]> {
  const rows = await listDirectory(s, {});
  const may = await peopleInScope(
    s,
    rows.map((r) => r.personId),
    p['attendance.device.manage'],
  );
  return rows
    .filter((r) => may.has(r.personId))
    .map((r) => ({
      personId: r.personId,
      name: r.fullName,
      employeeCode: r.employeeCode ?? '',
    }));
}

export interface DeviceUsersView {
  mapped: {
    id: string;
    deviceUserId: string;
    /** Null when the person is outside the caller's scope. */
    person: (PersonLabel & { personId: string }) | null;
    effectiveFrom: string;
    effectiveTo: string | null;
  }[];
  /** Ids with waiting reads on days no mapping covers, whether or not the id is matched elsewhere. */
  unknown: { deviceUserId: string; reads: number; first: string; last: string }[];
  /** Every waiting read, by why it waits (`ready`: matched since it was last looked at). */
  waiting: { reason: string; reads: number }[];
}

export async function deviceUsers(s: ScopedSession, deviceId: string): Promise<DeviceUsersView> {
  const device = await s.get(devicesResource, deviceId);
  const rows = await s.tx
    .select()
    .from(attendanceDeviceUsers)
    .where(
      and(
        eq(attendanceDeviceUsers.orgId, s.actor.orgId),
        eq(attendanceDeviceUsers.deviceId, deviceId),
      ),
    )
    .orderBy(asc(attendanceDeviceUsers.deviceUserId), desc(attendanceDeviceUsers.effectiveFrom));
  const visible = await peopleInScope(
    s,
    rows.map((r) => r.personId),
    p['attendance.device.read'],
  );
  const labels = await personLabels(s, [...visible]);
  const lines = await s.tx
    .select({
      deviceUserId: attendanceDeviceLines.deviceUserId,
      at: attendanceDeviceLines.occurredAt,
      reason: attendanceDeviceLines.waitingReason,
      rejectedAt: attendanceDeviceLines.rejectedAt,
    })
    .from(attendanceDeviceLines)
    .where(
      and(
        eq(attendanceDeviceLines.orgId, s.actor.orgId),
        eq(attendanceDeviceLines.deviceId, deviceId),
        eq(attendanceDeviceLines.status, 'waiting'),
      ),
    )
    .orderBy(asc(attendanceDeviceLines.occurredAt));
  const unmatched = new Map<string, { reads: number; first: Date; last: Date }>();
  const reasons = new Map<string, number>();
  for (const line of lines) {
    // The day on the device's clock, which is what a mapping's dates are read against.
    const date = businessDate(device.timeZone, line.at);
    const covered = rows.some(
      (m) =>
        m.deviceUserId === line.deviceUserId &&
        m.effectiveFrom <= date &&
        (m.effectiveTo === null || m.effectiveTo >= date),
    );
    const reason = line.rejectedAt
      ? 'rejected'
      : !covered
        ? 'unmatched'
        : line.reason === null || line.reason === 'unmatched'
          ? 'ready'
          : line.reason === 'rejected'
            ? 'released'
            : line.reason;
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    if (covered) continue;
    const row = unmatched.get(line.deviceUserId);
    if (row) {
      row.reads += 1;
      row.last = line.at;
    } else unmatched.set(line.deviceUserId, { reads: 1, first: line.at, last: line.at });
  }
  return {
    mapped: rows.map((r) => ({
      id: r.id,
      deviceUserId: r.deviceUserId,
      person: visible.has(r.personId) ? { personId: r.personId, ...labels.get(r.personId)! } : null,
      effectiveFrom: r.effectiveFrom,
      effectiveTo: r.effectiveTo,
    })),
    unknown: [...unmatched]
      .map(([deviceUserId, x]) => ({
        deviceUserId,
        reads: x.reads,
        first: x.first.toISOString(),
        last: x.last.toISOString(),
      }))
      .sort((a, b) => a.deviceUserId.localeCompare(b.deviceUserId, 'en', { numeric: true })),
    waiting: [...reasons]
      .map(([reason, reads]) => ({ reason, reads }))
      .sort((a, b) => a.reason.localeCompare(b.reason)),
  };
}

/** A first mapping covers everything the device holds. */
export const FROM_THE_START = '2000-01-01';

/**
 * Says whom a device user id stands for, from a date. A past mapping is never given another
 * person: an id that goes to someone else needs the date it does, and the row in force ends the
 * day before, so earlier reads stay with whoever held the id then.
 */
export async function mapDeviceUser(
  s: ScopedSession,
  input: {
    deviceId: string;
    deviceUserId: string;
    personId: string;
    effectiveFrom?: string | undefined;
  },
): Promise<DeviceUsersView> {
  const device = await s.get(devicesResource, input.deviceId);
  if (!(await s.allows(devicesResource, p['attendance.device.manage'], device)))
    throw new NotFoundError();
  const deviceUserId = normaliseUserId(input.deviceUserId);
  if (!/^[\w.-]{1,32}$/.test(deviceUserId))
    throw new ValidationError('errors.attendance.deviceUserId');
  if (
    !(await peopleInScope(s, [input.personId], p['attendance.device.manage'])).has(input.personId)
  )
    throw new NotFoundError();
  await s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`attendance:device-user:${input.deviceId}:${deviceUserId}`}))`,
  );
  const rows = await s.tx
    .select()
    .from(attendanceDeviceUsers)
    .where(
      and(
        eq(attendanceDeviceUsers.orgId, s.actor.orgId),
        eq(attendanceDeviceUsers.deviceId, input.deviceId),
        eq(attendanceDeviceUsers.deviceUserId, deviceUserId),
      ),
    );
  const open = rows.find((r) => r.effectiveTo === null);
  // Said again for the same person: nothing to change.
  if (open?.personId === input.personId && input.effectiveFrom === undefined)
    return deviceUsers(s, input.deviceId);
  if (rows.length > 0 && input.effectiveFrom === undefined)
    throw new ConflictError('errors.attendance.deviceUserDate');
  const from = input.effectiveFrom ?? FROM_THE_START;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new ValidationError('errors.core.badDate');
  if (rows.some((r) => r.effectiveFrom >= from))
    throw new ConflictError('errors.attendance.deviceUserLater');
  for (const row of rows.filter((r) => r.effectiveTo === null || r.effectiveTo >= from))
    await s.tx
      .update(attendanceDeviceUsers)
      .set({ effectiveTo: addDays(from, -1), updatedBy: s.actor.userId })
      .where(eq(attendanceDeviceUsers.id, row.id));
  await s.tx.insert(attendanceDeviceUsers).values({
    orgId: s.actor.orgId,
    deviceId: input.deviceId,
    deviceUserId,
    personId: input.personId,
    effectiveFrom: from,
    createdBy: s.actor.userId,
  });
  await s.audit({
    action: 'attendance.device.user_mapped',
    entityType: DEVICE_AUDIT.user,
    entityId: input.deviceId,
    metadata: { deviceUserId, personId: input.personId, from },
  });
  return deviceUsers(s, input.deviceId);
}

/**
 * Clears the waiting reads taken from a user-id column the device no longer reads: their ids match
 * nobody and no file brings them again. They are kept, marked discarded.
 */
export async function clearStaleReads(
  s: ScopedSession,
  deviceId: string,
): Promise<{ cleared: number }> {
  const device = await s.get(devicesResource, deviceId);
  if (!(await s.allows(devicesResource, p['attendance.device.manage'], device)))
    throw new NotFoundError();
  const userColumn = String(logFormatSchema.parse(device.definition).userColumn);
  const cleared = await s.tx
    .update(attendanceDeviceLines)
    .set({ status: 'discarded' })
    .where(
      and(
        eq(attendanceDeviceLines.orgId, s.actor.orgId),
        eq(attendanceDeviceLines.deviceId, deviceId),
        freeToDiscard,
        sql`split_part(${attendanceDeviceLines.columns}, ':', 2) <> ${userColumn}`,
      ),
    )
    .returning({ id: attendanceDeviceLines.id });
  await s.audit({
    action: 'attendance.device.reads_cleared',
    entityType: DEVICE_AUDIT.device,
    entityId: deviceId,
    metadata: { reads: cleared.length, userColumn },
  });
  return { cleared: cleared.length };
}

/** Imports whose reads wait for a second person, on devices the caller may see. */
export async function pendingConfirmations(s: ScopedSession): Promise<
  {
    confirmationId: string;
    requestId: string;
    deviceId: string;
    device: string;
    by: string | null;
    on: string;
    /** Whose own reads these are, when the request is one person's. */
    about: string | null;
    /** Nobody is assigned to decide it, and whether anybody holds the role. */
    unassigned: boolean;
    noHrAdministrator: boolean;
  }[]
> {
  const devices = await s.list(devicesResource);
  if (devices.length === 0) return [];
  const rows = await s.tx
    .select({
      confirmationId: approvalRequests.entityId,
      deviceId: attendanceDeviceImports.deviceId,
      at: attendanceDeviceImports.importedAt,
      by: users.name,
      requestId: approvalRequests.id,
      about: sql<string | null>`${approvalRequests.facts} ->> 'about'`,
      unassigned: sql<boolean>`not exists (
        select 1 from ${approvalAssignments} a
         where a.request_id = ${approvalRequests.id} and a.status = 'pending')`,
    })
    .from(approvalRequests)
    .innerJoin(
      attendanceDeviceImports,
      sql`${attendanceDeviceImports.id}::text = coalesce(${approvalRequests.facts} ->> 'importId', ${approvalRequests.entityId}::text)`,
    )
    .leftJoin(users, eq(users.id, attendanceDeviceImports.importedBy))
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, DEVICE_IMPORT_APPROVAL),
        eq(approvalRequests.status, 'pending'),
        inArray(
          attendanceDeviceImports.deviceId,
          devices.map((d) => d.id),
        ),
      ),
    )
    .orderBy(desc(attendanceDeviceImports.importedAt));
  const timeZone = await orgTimeZone(s);
  const stuck = rows.some((r) => r.unassigned);
  const noHrAdministrator = stuck && !(await hasHrAdministrator(s));
  return rows.map((r) => ({
    confirmationId: r.confirmationId,
    requestId: r.requestId,
    deviceId: r.deviceId,
    device: devices.find((d) => d.id === r.deviceId)!.name,
    by: r.by,
    on: businessDate(timeZone, r.at),
    about: r.about,
    unassigned: r.unassigned,
    noHrAdministrator: r.unassigned && noHrAdministrator,
  }));
}

export interface DeviceImportView {
  id: string;
  kind: 'file' | 'rerun';
  fileName: string | null;
  sha256: string | null;
  counts: Record<string, number>;
  firstDate: string | null;
  lastDate: string | null;
  by: string | null;
  /** The organisation's date of the import. */
  on: string;
  /** What came of the reads a second person confirmed, over all the requests. */
  confirmed: ConfirmationOutcome | null;
}

export async function deviceImports(
  s: ScopedSession,
  deviceId: string,
): Promise<DeviceImportView[]> {
  await s.get(devicesResource, deviceId);
  const rows = await s.tx
    .select({ row: attendanceDeviceImports, by: users.name })
    .from(attendanceDeviceImports)
    .leftJoin(users, eq(users.id, attendanceDeviceImports.importedBy))
    .where(
      and(
        eq(attendanceDeviceImports.orgId, s.actor.orgId),
        eq(attendanceDeviceImports.deviceId, deviceId),
      ),
    )
    .orderBy(desc(attendanceDeviceImports.importedAt))
    .limit(100);
  const timeZone = await orgTimeZone(s);
  const decided =
    rows.length === 0
      ? []
      : await s.tx
          .select({ importId: auditLog.entityId, metadata: auditLog.metadata })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.orgId, s.actor.orgId),
              eq(auditLog.action, DEVICE_CONFIRMED),
              inArray(
                auditLog.entityId,
                rows.map((x) => x.row.id),
              ),
            ),
          );
  const confirmed = new Map<string, ConfirmationOutcome>();
  for (const d of decided) {
    const m = d.metadata as unknown as ConfirmationOutcome;
    const sum = confirmed.get(d.importId!) ?? {
      imported: 0,
      waiting: 0,
      repeats: 0,
      skipped: 0,
      unraised: 0,
    };
    for (const key of ['imported', 'waiting', 'repeats', 'skipped', 'unraised'] as const)
      sum[key] += m[key] ?? 0;
    confirmed.set(d.importId!, sum);
  }
  return rows.map(({ row, by }) => ({
    id: row.id,
    confirmed: confirmed.get(row.id) ?? null,
    kind: row.kind as DeviceImportView['kind'],
    fileName: row.fileName,
    sha256: row.fileSha256,
    counts: row.counts,
    firstDate: row.firstDate,
    lastDate: row.lastDate,
    by,
    on: businessDate(timeZone, row.importedAt),
  }));
}

/** Where a punch came from: the device, the file and the line. Null for any other punch. */
export async function punchOrigin(
  s: ScopedSession,
  punchId: string,
): Promise<{ device: string; fileName: string | null; line: number; writtenAs: string } | null> {
  const [row] = await s.tx
    .select({
      personId: attendancePunches.personId,
      device: attendanceDevices.name,
      fileName: attendanceDeviceImports.fileName,
      line: attendanceDeviceLines.lineNo,
      writtenAs: attendanceDeviceLines.writtenAs,
    })
    .from(attendanceDeviceLines)
    .innerJoin(attendancePunches, eq(attendancePunches.id, attendanceDeviceLines.punchId))
    .innerJoin(attendanceDevices, eq(attendanceDevices.id, attendanceDeviceLines.deviceId))
    .innerJoin(
      attendanceDeviceImports,
      eq(attendanceDeviceImports.id, attendanceDeviceLines.importId),
    )
    .where(
      and(
        eq(attendanceDeviceLines.orgId, s.actor.orgId),
        eq(attendanceDeviceLines.punchId, punchId),
      ),
    );
  if (!row) return null;
  const may = await peopleInScope(s, [row.personId], p['attendance.record.read']);
  if (!may.has(row.personId)) throw new NotFoundError();
  return { device: row.device, fileName: row.fileName, line: row.line, writtenAs: row.writtenAs };
}

/**
 * The days that rest on device reads alone: every punch a person made in the day came from a
 * device (the automatic check-out does not count either way).
 */
export async function deviceOnlyDays(
  s: ScopedSession,
  input: { from: string; to: string },
): Promise<
  { date: string; personId: string; name: string; employeeCode: string; reads: number }[]
> {
  const valid = /^\d{4}-\d{2}-\d{2}$/;
  if (!valid.test(input.from) || !valid.test(input.to) || input.to < input.from)
    throw new ValidationError('errors.core.badDate');
  if (addDays(input.from, 62) < input.to)
    throw new ValidationError('errors.attendance.rangeTooLong');
  const inRange = await s.tx
    .select({ personId: attendancePunches.personId })
    .from(attendanceDeviceLines)
    .innerJoin(attendancePunches, eq(attendancePunches.id, attendanceDeviceLines.punchId))
    .where(
      and(
        eq(attendanceDeviceLines.orgId, s.actor.orgId),
        sql`${attendanceDeviceLines.workDate} between ${input.from} and ${input.to}`,
      ),
    );
  const ids = [
    ...(await peopleInScope(
      s,
      inRange.map((r) => r.personId),
      p['attendance.device.read'],
    )),
  ];
  if (ids.length === 0) return [];
  const timeZone = await orgTimeZone(s);
  const trusted = trustedSession(s);
  const directory = await loadDirectory(
    trusted,
    ids,
    addDays(input.from, -2),
    addDays(input.to, 2),
  );
  const punches = await s.tx
    .select({
      personId: attendancePunches.personId,
      at: attendancePunches.punchedAt,
      source: attendancePunches.source,
    })
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, s.actor.orgId),
        inArray(attendancePunches.personId, ids),
        sql`${attendancePunches.punchedAt} >= ${new Date(dayStartMs(addDays(input.from, -1), timeZone)).toISOString()}`,
        sql`${attendancePunches.punchedAt} < ${new Date(dayStartMs(addDays(input.to, 2), timeZone)).toISOString()}`,
      ),
    );
  const days = new Map<string, { device: number; other: number; personId: string; date: string }>();
  for (const punch of punches) {
    if (punch.source === 'system') continue;
    const { date } = owningDayIn(directory, timeZone, punch.personId, punch.at);
    if (date < input.from || date > input.to) continue;
    const key = `${date}|${punch.personId}`;
    const day = days.get(key) ?? { device: 0, other: 0, personId: punch.personId, date };
    if (punch.source === 'device') day.device += 1;
    else day.other += 1;
    days.set(key, day);
  }
  const labels = await personLabels(s, ids);
  return [...days.values()]
    .filter((d) => d.other === 0 && d.device > 0)
    .map((d) => ({
      date: d.date,
      personId: d.personId,
      ...labels.get(d.personId)!,
      reads: d.device,
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}
