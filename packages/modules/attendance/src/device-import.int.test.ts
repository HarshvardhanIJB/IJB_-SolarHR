import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq, sql } from '@solarhr/db/orm';
import {
  attendanceDailyRecords,
  attendanceDeviceImports,
  attendanceDeviceLines,
  attendancePunches,
  auditLog,
  employments,
  locations,
  positionVersions,
} from '@solarhr/db';
import { AccessDeniedError, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { previewDeviceImport, runDeviceImport } from './device-import';
import { owningDayIn } from './device-days';
import {
  deviceImports,
  deviceOnlyDays,
  deviceUsers,
  listDevices,
  mapDeviceUser,
  punchOrigin,
  saveDevice,
} from './devices';
import { loadDirectory } from './compute';
import { zonedMs } from './engine';
import { owningDay } from './person';
import { punch } from './punch';
import { DEVICE_LOG_FORMATS } from './pure/device-log';
import { assignRoster, listPatterns, listShifts } from './roster';
import { registerPeriodLock, resetSeams } from './seams';
import { grantRole, seedAttendanceForTest } from './testing';

/*
 * A demo site's device log told as one story: a dry run that writes nothing, the import, the same
 * file again with no change, an unknown id matched and run again, a closed day held back, and the
 * day's record on the muster. The log lines and the people's ids are invented.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, TZ));
const NOW = ist('2026-11-20', '12:00');

const read = (user: string, at: string, state: '0' | '1') =>
  `${user.padStart(5)}\t${at}\t1\t${state}\t1\t0`;
const LOG = [
  read('5', '2026-11-16 09:02:11', '0'),
  read('5', '2026-11-16 09:02:30', '0'),
  read('5', '2026-11-16 18:10:00', '1'),
  read('4', '2026-11-16 09:30:00', '0'),
  read('4', '2026-11-16 18:05:00', '1'),
  read('99', '2026-11-16 09:00:00', '0'),
  read('5', '2026-11-16 09:02:11', '0'),
  'not a read',
].join('\r\n');
const file = { name: '1_attlog.dat', text: LOG };

describe.skipIf(!gate.available)('device log import (database)', () => {
  let t: SeededTestDatabase;
  let sameer: Actor; // the person behind POS-0005
  let kavita: Actor; // HR administrator
  let deviceId: string;
  let entityId: string;
  const five = () => t.id('person:POS-0005');
  const four = () => t.id('person:POS-0004');
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const punches = () =>
    t.client.db
      .select()
      .from(attendancePunches)
      .where(eq(attendancePunches.orgId, t.orgId))
      .orderBy(asc(attendancePunches.punchedAt));
  const record = async (personId: string, date: string) => {
    const [row] = await t.client.db
      .select()
      .from(attendanceDailyRecords)
      .where(
        and(
          eq(attendanceDailyRecords.personId, personId),
          eq(attendanceDailyRecords.workDate, date),
        ),
      );
    return row;
  };
  const refusal = async (promise: PromiseLike<unknown>) => {
    try {
      await promise;
      return null;
    } catch (error) {
      return error as Error;
    }
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedAttendanceForTest(t);
    sameer = await grantRole(t, 'employee', 'employee');
    kavita = await t.actor('hradmin');
    const [site] = await t.client.db
      .select()
      .from(locations)
      .where(eq(locations.orgId, t.orgId))
      .orderBy(asc(locations.code))
      .limit(1);
    entityId = site!.legalEntityId;
    const device = await as(kavita, (s) =>
      saveDevice(s, {
        name: 'Demo gate',
        locationId: site!.id,
        timeZone: TZ,
        format: 'attlog',
        definition: DEVICE_LOG_FORMATS[0]!.definition,
        directionRule: 'alternate',
        repeatSeconds: 60,
        active: true,
      }),
    );
    deviceId = device.id;
    for (const [deviceUserId, personId] of [
      ['5', five()],
      ['4', four()],
    ] as const)
      await as(kavita, (s) => mapDeviceUser(s, { deviceId, deviceUserId, personId }));
  }, 180_000);
  afterAll(async () => {
    resetSeams();
    await t?.drop();
  });

  it('says what a log would do, and writes nothing', async () => {
    const report = await as(kavita, (s) =>
      previewDeviceImport(s, { deviceId, file }, { now: NOW }),
    );
    expect(report).toMatchObject({
      rows: 8,
      toImport: 4,
      already: 0,
      // A second read within a minute, and the same line twice.
      repeats: 2,
      unknown: [{ deviceUserId: '99', reads: 1 }],
      closed: { reads: 0, dates: [] },
      unreadableCount: 1,
      unreadable: [{ line: 8, code: 'FEW_COLUMNS' }],
      daysChanging: 0,
      daysNew: 2,
      from: '2026-11-16',
      to: '2026-11-16',
    });
    expect(report.people.map((p) => [p.deviceUserId, p.reads]).sort()).toEqual([
      ['4', 2],
      ['5', 2],
    ]);
    expect(await punches()).toEqual([]);
    expect(await t.client.db.select().from(attendanceDeviceLines)).toEqual([]);
    expect(await t.client.db.select().from(attendanceDeviceImports)).toEqual([]);
  });

  it('imports them as device punches the day is worked out from, traced to file and line', async () => {
    const done = await as(kavita, (s) => runDeviceImport(s, { deviceId, file }, { now: NOW }));
    expect(done.toImport).toBe(4);
    const rows = await punches();
    expect(rows.map((r) => [r.personId, r.direction, r.source, r.locationStatus])).toEqual([
      [five(), 'in', 'device', 'not_checked'],
      [four(), 'in', 'device', 'not_checked'],
      [four(), 'out', 'device', 'not_checked'],
      [five(), 'out', 'device', 'not_checked'],
    ]);
    expect(rows.every((r) => r.selfieDocumentId === null && r.createdBy === kavita.userId)).toBe(
      true,
    );
    const day = await record(five(), '2026-11-16');
    expect(day).toMatchObject({ status: 'present' });
    expect(day!.firstInAt).toEqual(rows[0]!.punchedAt);
    expect(day!.lastOutAt).toEqual(rows[3]!.punchedAt);
    expect(await as(kavita, (s) => punchOrigin(s, rows[0]!.id))).toEqual({
      device: 'Demo gate',
      fileName: '1_attlog.dat',
      line: 1,
      writtenAs: '2026-11-16 09:02:11',
    });
    const audits = await t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'attendance.punch'));
    expect(audits).toHaveLength(4);
    expect(audits.every((a) => a.actorUserId === kavita.userId)).toBe(true);
    const [history] = await as(kavita, (s) => deviceImports(s, deviceId));
    expect(history).toMatchObject({
      kind: 'file',
      fileName: '1_attlog.dat',
      counts: { imported: 4, repeats: 2, unknown: 1, unreadable: 1 },
    });
  });

  it('changes nothing when the same file is imported again', async () => {
    const before = { punches: await punches(), day: await record(five(), '2026-11-16') };
    const again = await as(kavita, (s) => runDeviceImport(s, { deviceId, file }, { now: NOW }));
    expect(again).toMatchObject({ toImport: 0, already: 5, repeats: 1, daysChanging: 0 });
    expect(await punches()).toEqual(before.punches);
    expect(await record(five(), '2026-11-16')).toEqual(before.day);
  });

  it('knows the same reads again after the device’s time zone is corrected', async () => {
    const [device] = await as(kavita, (s) => listDevices(s));
    const saved = (timeZone: string) =>
      as(kavita, (s) =>
        saveDevice(s, {
          id: device!.id,
          name: device!.name,
          locationId: device!.locationId,
          timeZone,
          format: device!.format,
          definition: device!.definition,
          directionRule: device!.directionRule,
          repeatSeconds: device!.repeatSeconds,
          active: true,
        }),
      );
    await saved('Asia/Dubai');
    const again = await as(kavita, (s) => previewDeviceImport(s, { deviceId, file }, { now: NOW }));
    expect(again).toMatchObject({ toImport: 0, already: 5 });
    await saved(TZ);
  });

  it('holds an unknown id’s reads until it is matched, then runs them without the file', async () => {
    const users = await as(kavita, (s) => deviceUsers(s, deviceId));
    expect(users.unknown.map((u) => [u.deviceUserId, u.reads])).toEqual([['99', 1]]);
    await as(kavita, (s) =>
      mapDeviceUser(s, { deviceId, deviceUserId: '099', personId: t.id('person:POS-0003') }),
    );
    const done = await as(kavita, (s) => runDeviceImport(s, { deviceId }, { now: NOW }));
    expect(done.toImport).toBe(1);
    expect((await punches()).filter((p) => p.personId === t.id('person:POS-0003'))).toHaveLength(1);
    expect((await as(kavita, (s) => listDevices(s)))[0]!.waiting).toBe(0);
    const none = await as(kavita, (s) => runDeviceImport(s, { deviceId }, { now: NOW }));
    expect(none.toImport).toBe(0);
  });

  it('refuses the reads of a closed day, names it, and takes the rest; later they run', async () => {
    registerPeriodLock((_s, query) => Promise.resolve(query.date === '2026-11-17'));
    const two = {
      name: '2_attlog.dat',
      text: [
        read('5', '2026-11-17 09:00:00', '0'),
        read('5', '2026-11-18 09:00:00', '0'),
        read('5', '2026-11-18 18:00:00', '1'),
        read('5', '2026-11-25 09:00:00', '0'),
        read('888', '2026-11-25 09:00:00', '0'),
      ].join('\n'),
    };
    const done = await as(kavita, (s) => runDeviceImport(s, { deviceId, file: two }, { now: NOW }));
    expect(done).toMatchObject({
      toImport: 2,
      closed: { reads: 1, dates: ['2026-11-17'] },
      future: 2,
      later: 0,
    });
    expect(await record(five(), '2026-11-17')).toBeUndefined();
    // A time still to come is not kept at all.
    const waiting = await t.client.db
      .select()
      .from(attendanceDeviceLines)
      .where(eq(attendanceDeviceLines.status, 'waiting'));
    expect(waiting.map((w) => w.writtenAs)).toEqual(['2026-11-17 09:00:00']);
    resetSeams();
    const later = await as(kavita, (s) => runDeviceImport(s, { deviceId }, { now: NOW }));
    expect(later.toImport).toBe(1);
    expect((await record(five(), '2026-11-17'))?.firstInAt).toEqual(ist('2026-11-17', '09:00'));
  });

  it('shows the days that rest on device reads alone, until the person punches too', async () => {
    const days = () =>
      as(kavita, (s) => deviceOnlyDays(s, { from: '2026-11-01', to: '2026-11-30' }));
    expect((await days()).filter((d) => d.personId === five()).map((d) => d.date)).toEqual([
      '2026-11-16',
      '2026-11-17',
      '2026-11-18',
    ]);
    await as(sameer, (s) =>
      punch(
        s,
        { idempotencyKey: 'device-test-own-1', source: 'web' },
        { now: ist('2026-11-18', '18:30') },
      ),
    );
    expect((await days()).filter((d) => d.personId === five()).map((d) => d.date)).toEqual([
      '2026-11-16',
      '2026-11-17',
    ]);
  });

  it('brings in only people inside the importer’s scope, and nothing for someone without the right', async () => {
    const seats = await t.client.db
      .select({ personId: employments.personId, entity: positionVersions.legalEntityId })
      .from(employments)
      .innerJoin(positionVersions, eq(positionVersions.positionId, employments.positionId))
      .where(sql`${employments.endDate} is null and ${positionVersions.effectiveTo} is null`);
    const elsewhere = seats.find((x) => x.entity !== entityId);
    expect(elsewhere).toBeDefined();
    await as(kavita, (s) =>
      mapDeviceUser(s, { deviceId, deviceUserId: '700', personId: elsewhere!.personId }),
    );
    const one = { name: '3_attlog.dat', text: read('700', '2026-11-19 09:00:00', '0') };
    const scoped: Actor = {
      ...kavita,
      grants: kavita.grants.map((g) =>
        g.permission === 'attendance.device.import'
          ? { ...g, scopeType: 'entity' as const, scopeRef: entityId }
          : g,
      ),
    };
    const report = await as(scoped, (s) =>
      previewDeviceImport(s, { deviceId, file: one }, { now: NOW }),
    );
    expect(report).toMatchObject({ toImport: 0, outsideAccess: 1, people: [] });
    expect(
      await refusal(as(sameer, (s) => previewDeviceImport(s, { deviceId, file: one }))),
    ).toBeInstanceOf(AccessDeniedError);
  });

  it('keeps imports as they are, and a used line cannot change', async () => {
    const message = async (statement: ReturnType<typeof sql>) => {
      const error = await refusal(t.client.db.execute(statement));
      return `${error?.message} ${(error?.cause as Error | undefined)?.message ?? ''}`;
    };
    expect(await message(sql`update attendance_device_imports set kind = 'rerun'`)).toContain(
      'append-only',
    );
    expect(
      await message(sql`update attendance_device_lines set line_no = 9 where status = 'imported'`),
    ).toContain('cannot change');
    expect(await message(sql`delete from attendance_device_lines`)).toContain('never deleted');
  });

  it('finds the same day for an instant as the punch screen does, night shifts included', async () => {
    const shifts = await as(kavita, (s) => listShifts(s));
    const patterns = await as(kavita, (s) => listPatterns(s));
    await as(kavita, (s) =>
      assignRoster(s, {
        targetType: 'person',
        targetId: four(),
        shiftId: shifts.find((x) => x.code === 'NGT')!.id,
        weekPatternId: patterns.find((x) => x.code === 'SUN')!.id,
        effectiveFrom: '2026-12-01',
      }),
    );
    const instants = [
      ['2026-12-03', '21:00'],
      ['2026-12-04', '02:00'],
      ['2026-12-04', '06:30'],
      ['2026-12-04', '13:00'],
      ['2026-11-16', '00:10'],
    ] as const;
    for (const [date, time] of instants) {
      const at = ist(date, time);
      await as(kavita, async (s) => {
        const directory = await loadDirectory(s, [four()], '2026-11-01', '2026-12-31');
        expect(owningDayIn(directory, TZ, four(), at).date, `${date} ${time}`).toBe(
          (await owningDay(s, four(), at)).date,
        );
      });
    }
  });
});
