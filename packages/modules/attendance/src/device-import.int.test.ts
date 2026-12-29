import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceDailyRecords,
  attendanceDeviceImports,
  attendanceDeviceLines,
  attendanceHolidayClaims,
  attendancePunches,
  auditLog,
  employments,
  locations,
  notifications,
  positionVersions,
  roleAssignments,
} from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  rejectRequest,
  sendBackRequest,
  systemActor,
  withdrawRequest,
  withScope,
  type Actor,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import './register';
import { loadDirectory, recomputeDays } from './compute';
import { previewConfirmation, previewDeviceImport, runDeviceImport } from './device-import';
import { owningDayIn } from './device-days';
import { confirmationOutcome, rejectedReads, releaseRejectedReads } from './device-held';
import { decidedDays } from './device-decisions';
import { dayKey } from './device-seams';
import { deviceSettings, requestPunchedDaysRule, saveDeviceSettings } from './device-settings';
import { requestRegularisation } from './regularisation';
import {
  clearStaleReads,
  deviceImports,
  deviceOnlyDays,
  deviceUsers,
  listDevices,
  mapDeviceUser,
  pendingConfirmations,
  punchOrigin,
  saveDevice,
} from './devices';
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
/** A file as it arrives: its bytes. */
const log = (name: string, text: string) => ({ name, bytes: Buffer.from(text) });
const file = log('1_attlog.dat', LOG);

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
    // This story reads back to last spring; the age rule has its own case below.
    await as(kavita, (s) => saveDeviceSettings(s, { confirmOlderThanDays: 3650 }));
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
      timeZone: TZ,
      guessed: 0,
      problems: [],
    });
    // What the file wrote beside what will be stored, so a wrong clock or date order shows.
    expect(report.people.find((p) => p.deviceUserId === '5')!.samples).toEqual([
      { written: '2026-11-16 09:02:11', date: '2026-11-16', time: '09:02', direction: 'in' },
      { written: '2026-11-16 18:10:00', date: '2026-11-16', time: '18:10', direction: 'out' },
    ]);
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
    const two = log(
      '2_attlog.dat',
      [
        read('5', '2026-11-17 09:00:00', '0'),
        read('5', '2026-11-18 09:00:00', '0'),
        read('5', '2026-11-18 18:00:00', '1'),
        read('5', '2026-11-25 09:00:00', '0'),
        read('888', '2026-11-25 09:00:00', '0'),
      ].join('\n'),
    );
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
    const one = log('3_attlog.dat', read('700', '2026-11-19 09:00:00', '0'));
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

  const settingsOf = async (name: string) =>
    (await as(kavita, (s) => listDevices(s))).find((d) => d.name === name)!;
  const change = async (name: string, patch: Partial<Parameters<typeof saveDevice>[1]>) => {
    const d = await settingsOf(name);
    await as(kavita, (s) =>
      saveDevice(s, {
        id: d.id,
        name: d.name,
        locationId: d.locationId,
        timeZone: d.timeZone,
        format: d.format,
        definition: d.definition,
        directionRule: d.directionRule,
        repeatSeconds: d.repeatSeconds,
        active: true,
        ...patch,
      }),
    );
  };
  const load = (text: string, extra: { holdOpenDays?: boolean; expect?: string } = {}) =>
    as(kavita, (s) =>
      runDeviceImport(s, { deviceId, file: log('x.dat', text), ...extra }, { now: NOW }),
    );
  const look = (text: string, holdOpenDays = false) =>
    as(kavita, (s) =>
      previewDeviceImport(s, { deviceId, file: log('x.dat', text), holdOpenDays }, { now: NOW }),
    );
  const punchesOn = async (personId: string, date: string) =>
    (await punches())
      .filter(
        (x) =>
          x.personId === personId &&
          x.punchedAt >= ist(date, '00:00') &&
          x.punchedAt <= ist(date, '23:59'),
      )
      .map((x) => x.punchedAt);

  it('reads a waiting read again under a corrected time zone before it becomes a punch', async () => {
    await load(read('61', '2026-11-10 09:00:00', '0'));
    await change('Demo gate', { timeZone: 'Asia/Dubai' });
    await as(kavita, (s) => mapDeviceUser(s, { deviceId, deviceUserId: '61', personId: four() }));
    await as(kavita, (s) => runDeviceImport(s, { deviceId }, { now: NOW }));
    expect(await punchesOn(four(), '2026-11-10')).toEqual([
      new Date(zonedMs('2026-11-10', '09:00', 'Asia/Dubai')),
    ]);
    await change('Demo gate', { timeZone: TZ });
  });

  it('reads a waiting read again under a corrected day and month order', async () => {
    const definition = {
      ...DEVICE_LOG_FORMATS[1]!.definition,
      skipLines: 0,
      dateFormat: 'dd/MM/yyyy' as const,
    };
    const gate = await settingsOf('Demo gate');
    const back = await as(kavita, (s) =>
      saveDevice(s, {
        name: 'Demo back gate',
        locationId: gate.locationId,
        timeZone: TZ,
        format: 'custom',
        definition,
        directionRule: 'alternate',
        repeatSeconds: 60,
        active: true,
      }),
    );
    // Written 05/04: the 4th of May is meant, and day-first reads it as the 5th of April.
    await as(kavita, (s) =>
      runDeviceImport(
        s,
        { deviceId: back.id, file: log('b.csv', '7,05/04/2026,09:00,in') },
        { now: NOW },
      ),
    );
    await change('Demo back gate', {
      definition: { ...definition, dateFormat: 'MM/dd/yyyy' },
    });
    await as(kavita, (s) =>
      mapDeviceUser(s, { deviceId: back.id, deviceUserId: '7', personId: four() }),
    );
    await as(kavita, (s) => runDeviceImport(s, { deviceId: back.id }, { now: NOW }));
    expect(await punchesOn(four(), '2026-05-04')).toEqual([ist('2026-05-04', '09:00')]);
    expect(await punchesOn(four(), '2026-04-05')).toEqual([]);
  });

  it('leaves a waiting read that was read from other columns for its file', async () => {
    await load(read('62', '2026-11-09 09:00:00', '0'));
    const gate = await settingsOf('Demo gate');
    await change('Demo gate', { definition: { ...gate.definition, userColumn: 2 } });
    const report = await as(kavita, (s) => previewDeviceImport(s, { deviceId }, { now: NOW }));
    expect(report.otherColumns).toBeGreaterThan(0);
    expect(report.toImport).toBe(0);
    await change('Demo gate', { definition: gate.definition });
  });

  it('lists the days that would not hold together, and keeps them waiting when asked', async () => {
    const evening = read('5', '2026-11-12 18:00:00', '1');
    const morning = read('5', '2026-11-12 09:00:00', '0');
    const alone = await look(evening);
    expect(alone.problems.map((x) => [x.date, x.kind])).toEqual([['2026-11-12', 'noCheckOut']]);
    const held = await load(evening, { holdOpenDays: true });
    expect(held).toMatchObject({ toImport: 0, held: 1 });
    expect(await punchesOn(five(), '2026-11-12')).toEqual([]);
    // The morning's file brings the waiting evening with it, and the two go in in time order.
    const whole = await look(morning);
    expect(whole).toMatchObject({ toImport: 2, problems: [] });
    await load(morning);
    expect((await record(five(), '2026-11-12'))!.lastOutAt).toEqual(ist('2026-11-12', '18:00'));
  });

  it('says so when a later file would leave two arrivals in a row', async () => {
    await load(read('5', '2026-11-13 18:00:00', '1'));
    const report = await look(read('5', '2026-11-13 09:00:00', '0'));
    expect(report.problems.map((x) => x.kind)).toEqual(['twoArrivals']);
  });

  it('counts the reads whose direction the file did not say', async () => {
    await change('Demo gate', { directionRule: 'file' });
    const report = await look(
      ['09:00:00', '18:00:00'].map((time) => `    5\t2026-11-06 ${time}\t1\t9\t1\t0`).join('\n'),
    );
    expect(report).toMatchObject({ toImport: 2, guessed: 2 });
    await change('Demo gate', { directionRule: 'alternate' });
  });

  it('refuses to import a plan that moved after the dry run', async () => {
    const text = read('63', '2026-11-05 09:00:00', '0');
    const seen = await look(text);
    await as(kavita, (s) => mapDeviceUser(s, { deviceId, deviceUserId: '63', personId: four() }));
    expect((await refusal(load(text, { expect: seen.fingerprint })))?.message).toBe(
      'errors.attendance.devicePlanChanged',
    );
    expect(await punchesOn(four(), '2026-11-05')).toEqual([]);
    const now = await look(text);
    await load(text, { expect: now.fingerprint });
    expect(await punchesOn(four(), '2026-11-05')).toHaveLength(1);
  });

  it('lists a matched id’s waiting reads from before its match, with why they wait', async () => {
    await as(kavita, (s) =>
      mapDeviceUser(s, {
        deviceId,
        deviceUserId: '64',
        personId: four(),
        effectiveFrom: '2026-11-15',
      }),
    );
    await load(read('64', '2026-11-04 09:00:00', '0'));
    const users = await as(kavita, (s) => deviceUsers(s, deviceId));
    expect(users.unknown.map((u) => u.deviceUserId)).toContain('64');
    expect(users.waiting.find((w) => w.reason === 'unmatched')!.reads).toBeGreaterThan(0);
  });

  it('says which days could not be worked out', async () => {
    // Before the attendance policy starts: the punch is kept and no day can be computed.
    const done = await load(read('5', '2026-03-10 09:00:00', '0'));
    expect(done.recompute).toEqual({ skipped: 1, unraised: 0 });
  });

  it('records the hash of the bytes received', async () => {
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(read('65', '2026-11-03 09:00:00', '0')),
    ]);
    await as(kavita, (s) =>
      runDeviceImport(s, { deviceId, file: { name: 'bom.dat', bytes } }, { now: NOW }),
    );
    const imports = await as(kavita, (s) => deviceImports(s, deviceId));
    expect(imports.find((i) => i.fileName === 'bom.dat')!.sha256).toBe(
      createHash('sha256').update(bytes).digest('hex'),
    );
  });
});

describe.skipIf(!gate.available)('a second person for device reads (database)', () => {
  let t: SeededTestDatabase;
  let kavita: Actor; // HR administrator, the person of POS-0002
  let rohan: Actor; // HR executive of the same entity, the person of POS-0003
  let sameer: Actor; // the person of POS-0005
  let meera: Actor; // system administrator
  let deviceId: string;
  const person = (seat: string) => t.id(`person:${seat}`);
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const punchesOf = async (seat: string, date: string) =>
    (
      await t.client.db
        .select()
        .from(attendancePunches)
        .where(eq(attendancePunches.personId, person(seat)))
        .orderBy(asc(attendancePunches.punchedAt))
    ).filter((x) => x.punchedAt >= ist(date, '00:00') && x.punchedAt <= ist(date, '23:59'));
  const dayOf = (ids: string[], date: string) =>
    ids.flatMap((id) => [read(id, `${date} 09:00:00`, '0'), read(id, `${date} 18:00:00`, '1')]);
  const bring = (actor: Actor, lines: string[]) =>
    as(actor, (s) =>
      runDeviceImport(s, { deviceId, file: log('d.dat', lines.join('\n')) }, { now: NOW }),
    );
  const look = (actor: Actor, lines: string[]) =>
    as(actor, (s) =>
      previewDeviceImport(s, { deviceId, file: log('d.dat', lines.join('\n')) }, { now: NOW }),
    );
  const worked = (seat: string, date: string) =>
    withScope(t.client.db, systemActor(t.orgId), (s) =>
      recomputeDays(s, { personIds: [person(seat)], from: date, to: date, now: NOW }),
    );
  const pending = () => as(kavita, (s) => pendingConfirmations(s));
  const requestFor = async (confirmationId: string) =>
    (await pending()).find((x) => x.confirmationId === confirmationId)!;
  const seen = (actor: Actor, confirmationId: string) =>
    as(actor, (s) => previewConfirmation(s, { deviceId, confirmationId }, { now: NOW }));
  const linesOf = (importId: string) =>
    t.client.db
      .select()
      .from(attendanceDeviceLines)
      .where(eq(attendanceDeviceLines.importId, importId));
  const reject = async (actor: Actor, confirmationId: string) => {
    const request = await requestFor(confirmationId);
    await as(actor, (s) =>
      rejectRequest(s, request.requestId, { comment: 'Not what the door shows' }, { now: NOW }),
    );
  };
  const release = (actor: Actor, confirmationId: string) =>
    as(actor, (s) => releaseRejectedReads(s, { deviceId, confirmationId }));
  /** Saves the device again with one thing about how its file is read changed. */
  const configure = (change: { directionRule?: 'file' | 'alternate'; userColumn?: number }) =>
    as(kavita, async (s) => {
      const [d] = await listDevices(s);
      await saveDevice(s, {
        id: d!.id,
        name: d!.name,
        locationId: d!.locationId,
        timeZone: d!.timeZone,
        format: d!.format,
        definition: {
          ...d!.definition,
          userColumn: change.userColumn ?? d!.definition.userColumn,
        },
        directionRule: change.directionRule ?? d!.directionRule,
        repeatSeconds: d!.repeatSeconds,
        active: true,
      });
    });
  const decide = (actor: Actor, requestId: string) =>
    as(actor, (s) => approveRequest(s, requestId, { comment: null }, { now: NOW }));
  /** As the screen does it: look at what would go in, then approve. */
  const approve = async (actor: Actor, confirmationId: string) => {
    const request = await requestFor(confirmationId);
    await seen(actor, confirmationId);
    await decide(actor, request.requestId);
  };
  /** Runs `work` while the only HR administrator no longer holds the role. */
  const withoutHrAdministrator = async (work: () => Promise<void>) => {
    const theirs = eq(roleAssignments.userId, kavita.userId!);
    const held = await t.client.db.select().from(roleAssignments).where(theirs);
    await t.client.db
      .update(roleAssignments)
      .set({ effectiveFrom: '2000-01-01', effectiveTo: '2000-01-02' })
      .where(theirs);
    try {
      await work();
    } finally {
      for (const r of held)
        await t.client.db
          .update(roleAssignments)
          .set({ effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo })
          .where(eq(roleAssignments.id, r.id));
    }
  };
  const webPunch = (actor: Actor, date: string, time: string) =>
    as(actor, (s) =>
      punch(
        s,
        { idempotencyKey: `second-person-${actor.userId}-${date}-${time}`, source: 'web' },
        { now: ist(date, time) },
      ),
    );
  const refused = async (work: PromiseLike<unknown>) => {
    try {
      await work;
      return false;
    } catch {
      return true;
    }
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedAttendanceForTest(t);
    sameer = await grantRole(t, 'employee', 'employee');
    kavita = await t.actor('hradmin');
    rohan = await t.actor('hrexec');
    meera = await t.actor('admin');
    const [site] = await t.client.db
      .select()
      .from(locations)
      .where(and(eq(locations.orgId, t.orgId), eq(locations.code, 'PUN-HO')));
    const device = await as(kavita, (s) =>
      saveDevice(s, {
        name: 'Demo office door',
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
    for (const [deviceUserId, seat] of [
      ['1', 'POS-0003'],
      ['2', 'POS-0005'],
      ['3', 'POS-0002'],
    ] as const)
      await as(kavita, (s) => mapDeviceUser(s, { deviceId, deviceUserId, personId: person(seat) }));
  }, 180_000);
  afterAll(async () => {
    resetSeams();
    await t?.drop();
  });

  it('takes an ordinary import of days already worked out as absent straight in', async () => {
    await worked('POS-0005', '2026-10-19');
    const done = await bring(rohan, dayOf(['2'], '2026-10-19'));
    expect(done).toMatchObject({ toImport: 2, toConfirm: 0, touchedDays: 0 });
    expect(await punchesOf('POS-0005', '2026-10-19')).toHaveLength(2);
    expect(await as(kavita, (s) => pendingConfirmations(s))).toEqual([]);
  });

  it('never takes the importer’s own reads by their own import: another person confirms', async () => {
    const done = await bring(rohan, dayOf(['1', '2'], '2026-10-20'));
    expect(done).toMatchObject({ toImport: 2, toConfirm: 2, ownReads: 2 });
    expect(await punchesOf('POS-0005', '2026-10-20')).toHaveLength(2);
    expect(await punchesOf('POS-0003', '2026-10-20')).toEqual([]);
    const request = await requestFor(done.importId);
    expect(await refused(decide(rohan, request.requestId))).toBe(true);
    await approve(kavita, done.importId);
    const own = await punchesOf('POS-0003', '2026-10-20');
    expect(own.map((x) => [x.direction, x.source, x.createdBy])).toEqual([
      ['in', 'device', rohan.userId],
      ['out', 'device', rohan.userId],
    ]);
    const audits = await t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'attendance.device.confirmed'));
    expect(audits.map((a) => a.actorUserId)).toEqual([kavita.userId]);
  });

  it('waits for a second person before changing a day that has a punch', async () => {
    await webPunch(sameer, '2026-10-21', '09:00');
    const lines = [read('2', '2026-10-21 18:00:00', '1')];
    expect(await look(rohan, lines)).toMatchObject({
      toImport: 0,
      toConfirm: 1,
      ownReads: 0,
      touchedDays: 1,
      worse: [],
    });
    const done = await bring(rohan, lines);
    expect(await punchesOf('POS-0005', '2026-10-21')).toHaveLength(1);
    // Sent once: the same file again neither imports nor asks again.
    expect(await bring(rohan, lines)).toMatchObject({ toImport: 0, toConfirm: 0, pending: 1 });
    expect(await seen(kavita, done.importId)).toMatchObject({ toImport: 1, touchedDays: 1 });
    await approve(kavita, done.importId);
    expect(await punchesOf('POS-0005', '2026-10-21')).toHaveLength(2);
    const [day] = await t.client.db
      .select()
      .from(attendanceDailyRecords)
      .where(
        and(
          eq(attendanceDailyRecords.personId, person('POS-0005')),
          eq(attendanceDailyRecords.workDate, '2026-10-21'),
        ),
      );
    expect(day!.status).toBe('present');
  });

  it('waits for a second person on a day somebody has asked about', async () => {
    await as(sameer, (s) =>
      requestRegularisation(
        s,
        { workDate: '2026-11-18', kind: 'wfh', reason: 'Worked from home that day' },
        { now: ist('2026-11-19', '10:00') },
      ),
    );
    expect(await look(rohan, dayOf(['2'], '2026-11-18'))).toMatchObject({
      toImport: 0,
      toConfirm: 2,
      touchedDays: 1,
    });
  });

  it('waits for a second person on old reads, by the company’s own limit', async () => {
    const lines = dayOf(['2'], '2026-10-01');
    expect(await look(rohan, lines)).toMatchObject({
      toImport: 0,
      toConfirm: 2,
      oldReads: 2,
      olderThanDays: 45,
    });
    await as(kavita, (s) => saveDeviceSettings(s, { confirmOlderThanDays: 60 }));
    expect(await look(rohan, lines)).toMatchObject({ toImport: 2, toConfirm: 0 });
    expect(
      await refused(as(rohan, (s) => saveDeviceSettings(s, { confirmOlderThanDays: 90 }))),
    ).toBe(true);
    await as(kavita, (s) => saveDeviceSettings(s, { confirmOlderThanDays: 45 }));
  });

  it('refuses an approval of what the approver was not shown', async () => {
    await webPunch(sameer, '2026-10-26', '09:00');
    const done = await bring(rohan, [read('2', '2026-10-26 18:00:00', '1')]);
    const request = await requestFor(done.importId);
    await expect(decide(kavita, request.requestId)).rejects.toThrow(
      'errors.attendance.deviceLookFirst',
    );
    await seen(kavita, done.importId);
    // Something happens between the look and the decision.
    await webPunch(sameer, '2026-10-26', '18:00');
    await expect(decide(kavita, request.requestId)).rejects.toThrow(
      'errors.attendance.deviceChanged',
    );
    expect(await seen(kavita, done.importId)).toMatchObject({ toImport: 0, nearPunch: 1 });
    await decide(kavita, request.requestId);
    expect((await punchesOf('POS-0005', '2026-10-26')).map((x) => x.source)).toEqual([
      'web',
      'web',
    ]);
  });

  it('keeps rejected reads out of every later import until they are released', async () => {
    await webPunch(sameer, '2026-10-22', '09:00');
    const out = [read('2', '2026-10-22 18:00:31', '1')];
    const done = await bring(rohan, out);
    await reject(kavita, done.importId);
    expect(
      (await linesOf(done.importId)).map((l) => [l.status, l.waitingReason, l.rejectedBy]),
    ).toEqual([['waiting', 'rejected', kavita.userId]]);
    // The same file again, and the same read from an export that drops the seconds.
    for (const again of [out, [read('2', '2026-10-22 18:00', '1')]])
      expect(await bring(rohan, again)).toMatchObject({
        toImport: 0,
        toConfirm: 0,
        rejected: [{ reads: 1 }],
      });
    const rerun = await as(rohan, (s) => runDeviceImport(s, { deviceId }, { now: NOW }));
    expect(rerun.rejected).toMatchObject([{ reads: 1 }]);
    expect(await punchesOf('POS-0005', '2026-10-22')).toHaveLength(1);
    expect(await as(rohan, (s) => rejectedReads(s, deviceId))).toMatchObject([
      { confirmationId: done.importId, reads: 1, mayRelease: false },
    ]);
    await expect(release(rohan, done.importId)).rejects.toThrow(
      'errors.attendance.deviceReleaseBy',
    );
    expect(await release(kavita, done.importId)).toEqual({ released: 1 });
    expect(await look(rohan, out)).toMatchObject({ toConfirm: 1, rejected: [] });
  });

  it('does not let whoever sent the reads undo their rejection', async () => {
    await webPunch(sameer, '2026-10-29', '09:00');
    const done = await bring(kavita, [read('2', '2026-10-29 18:00:00', '1')]);
    await reject(meera, done.importId);
    await expect(release(kavita, done.importId)).rejects.toThrow(
      'errors.attendance.deviceReleaseOwn',
    );
    expect(await release(meera, done.importId)).toEqual({ released: 1 });
  });

  it('frees the reads of a request that was sent back', async () => {
    await webPunch(sameer, '2026-10-30', '09:00');
    const out = [read('2', '2026-10-30 18:00:00', '1')];
    const done = await bring(rohan, out);
    const request = await requestFor(done.importId);
    await as(kavita, (s) =>
      sendBackRequest(s, request.requestId, { comment: 'Check the date' }, { now: NOW }),
    );
    expect(
      (await linesOf(done.importId)).map((l) => [l.waitingReason, l.confirmationId, l.rejectedAt]),
    ).toEqual([[null, null, null]]);
    expect(await look(rohan, out)).toMatchObject({ toConfirm: 1 });
  });

  it('never lets someone confirm reads of their own days', async () => {
    await webPunch(kavita, '2026-10-23', '09:00');
    await bring(rohan, [read('3', '2026-10-23 18:00:00', '1')]);
    const request = (await pending()).find((x) => x.about !== null)!;
    await seen(kavita, request.confirmationId);
    expect(await refused(decide(kavita, request.requestId))).toBe(true);
    expect(await punchesOf('POS-0002', '2026-10-23')).toHaveLength(1);
    // With the only HR administrator in the file, the step falls to an administrator.
    await approve(meera, request.confirmationId);
    expect(await punchesOf('POS-0002', '2026-10-23')).toHaveLength(2);
  });

  it('counts a read beside the person’s own punch as that punch', async () => {
    await webPunch(sameer, '2026-10-28', '09:00');
    const report = await look(kavita, [
      read('2', '2026-10-28 09:02:00', '0'),
      read('2', '2026-10-28 18:00:00', '1'),
    ]);
    expect(report).toMatchObject({ nearPunch: 1, problems: [] });
    // The evening read closes the day the person opened: it is the departure, not a second arrival.
    expect(report.people[0]!.samples.map((x) => [x.time, x.direction])).toEqual([['18:00', 'out']]);
  });

  it('names the days that would come out worse before anything is sent', async () => {
    for (const time of ['09:00', '18:00'])
      await as(sameer, (s) =>
        punch(
          s,
          { idempotencyKey: `second-person-day-${time}`, source: 'web' },
          { now: ist('2026-10-27', time) },
        ),
      );
    await as(kavita, async (s) => {
      const [device] = await listDevices(s);
      await saveDevice(s, {
        id: device!.id,
        name: device!.name,
        locationId: device!.locationId,
        timeZone: TZ,
        format: device!.format,
        definition: device!.definition,
        directionRule: 'file',
        repeatSeconds: 60,
        active: true,
      });
    });
    const report = await look(kavita, [
      read('2', '2026-10-27 09:30:00', '1'),
      read('2', '2026-10-27 17:30:00', '0'),
    ]);
    expect(report.worse.map((x) => [x.date, x.before, x.after])).toEqual([
      ['2026-10-27', 'present', 'absent'],
    ]);
    expect(report.toImport).toBe(0);
    // The trial that found this left nothing behind.
    expect(await punchesOf('POS-0005', '2026-10-27')).toHaveLength(2);
  });

  it('refuses to give a used id to someone else without the date, and keeps the past match', async () => {
    const give = (seat: string, effectiveFrom?: string) =>
      as(kavita, (s) =>
        mapDeviceUser(s, {
          deviceId,
          deviceUserId: '80',
          personId: person(seat),
          ...(effectiveFrom ? { effectiveFrom } : {}),
        }),
      );
    await give('POS-0004');
    await give('POS-0004');
    await expect(give('POS-0005')).rejects.toThrow('errors.attendance.deviceUserDate');
    await expect(give('POS-0005', '2000-01-01')).rejects.toThrow(
      'errors.attendance.deviceUserLater',
    );
    const users = await give('POS-0005', '2026-11-01');
    expect(
      users.mapped
        .filter((m) => m.deviceUserId === '80')
        .map((m) => [m.person!.personId, m.effectiveFrom, m.effectiveTo]),
    ).toEqual([
      [person('POS-0005'), '2026-11-01', null],
      [person('POS-0004'), '2000-01-01', '2026-10-31'],
    ]);
  });

  it('asks about a possible approver’s own reads apart, so they hold nothing else up', async () => {
    await webPunch(kavita, '2026-11-03', '09:00');
    await webPunch(sameer, '2026-11-03', '09:00');
    const done = await bring(rohan, [
      read('3', '2026-11-03 18:00:00', '1'),
      read('2', '2026-11-03 18:00:00', '1'),
    ]);
    expect(done.confirmation).toEqual({ requests: 2, stuck: null });
    expect(await requestFor(done.importId)).toMatchObject({ about: null, unassigned: false });
    const own = (await pending()).find((x) => x.about !== null)!;
    await approve(kavita, done.importId);
    expect(await punchesOf('POS-0005', '2026-11-03')).toHaveLength(2);
    expect(await punchesOf('POS-0002', '2026-11-03')).toHaveLength(1);
    await approve(meera, own.confirmationId);
    expect(await punchesOf('POS-0002', '2026-11-03')).toHaveLength(2);
  });

  it('says when nobody can confirm, and when nobody holds the role', async () => {
    await webPunch(kavita, '2026-11-04', '09:00');
    // The administrator sends them and they are the only HR administrator's own: nobody is left.
    const done = await bring(meera, [read('3', '2026-11-04 18:00:00', '1')]);
    expect(done.confirmation).toEqual({
      requests: 1,
      stuck: { reads: 1, noHrAdministrator: false },
    });
    expect((await pending()).filter((x) => x.unassigned)).toMatchObject([
      { noHrAdministrator: false },
    ]);
    await withoutHrAdministrator(async () => {
      await webPunch(sameer, '2026-11-04', '09:00');
      expect((await bring(meera, [read('2', '2026-11-04 18:00:00', '1')])).confirmation).toEqual({
        requests: 1,
        stuck: { reads: 1, noHrAdministrator: true },
      });
    });
  });

  it('tells both people what a confirmation took and left, and keeps it in history', async () => {
    await webPunch(sameer, '2026-11-05', '09:00');
    await webPunch(sameer, '2026-11-06', '09:00');
    const done = await bring(rohan, [
      read('2', '2026-11-05 18:00:00', '1'),
      read('2', '2026-11-06 18:00:00', '1'),
    ]);
    // One day is closed before anyone confirms.
    registerPeriodLock((_s, query) => Promise.resolve(query.date === '2026-11-06'));
    try {
      await approve(kavita, done.importId);
    } finally {
      registerPeriodLock(null);
    }
    const outcome = { imported: 1, waiting: 1, repeats: 0, skipped: 0, unraised: 0 };
    expect(
      await as(kavita, (s) => confirmationOutcome(s, { deviceId, confirmationId: done.importId })),
    ).toEqual(outcome);
    const history = await as(rohan, (s) => deviceImports(s, deviceId));
    expect(history.find((i) => i.id === done.importId)!.confirmed).toEqual(outcome);
    const told = (
      await t.client.db
        .select()
        .from(notifications)
        .where(eq(notifications.eventKey, 'attendance.device.reads_confirmed'))
    ).filter((n) => n.body.includes('1 imported, 1 left waiting'));
    expect(told.map((n) => n.userId).sort()).toEqual([kavita.userId, rohan.userId].sort());
  });

  it('keeps a departure beside the person’s own arrival, and lists what it drops', async () => {
    // The rule a new device starts with: the file's own direction still counts here.
    await configure({ directionRule: 'alternate' });
    await webPunch(sameer, '2026-11-11', '17:58');
    // The file says this one went out: not the same event as the arrival three minutes before.
    const out = await look(kavita, [read('2', '2026-11-11 18:01:00', '1')]);
    expect(out).toMatchObject({ nearPunch: 0, dropped: [] });
    expect(out.toImport + out.toConfirm).toBe(1);
    expect(await look(kavita, [read('2', '2026-11-11 18:01:00', '0')])).toMatchObject({
      nearPunch: 1,
      dropped: [{ date: '2026-11-11', time: '18:01', why: 'near' }],
    });
  });

  it('says when reads were taken from another user-id column, and clears them', async () => {
    const waiting = [read('900', '2026-11-12 09:00:00', '0')];
    const done = await bring(rohan, waiting);
    const device = async () => (await as(kavita, (s) => listDevices(s)))[0]!;
    expect((await device()).stale).toBe(0);
    await configure({ userColumn: 4 });
    expect((await device()).stale).toBeGreaterThan(0);
    await expect(as(rohan, (s) => clearStaleReads(s, deviceId))).rejects.toThrow();
    const { cleared } = await as(kavita, (s) => clearStaleReads(s, deviceId));
    expect(cleared).toBeGreaterThan(0);
    expect((await device()).stale).toBe(0);
    expect((await linesOf(done.importId)).map((l) => l.status)).toEqual(['discarded']);
    // Put back, the same file takes the read up again.
    await configure({ userColumn: 0 });
    await bring(rohan, waiting);
    expect((await linesOf(done.importId)).map((l) => [l.status, l.waitingReason])).toEqual([
      ['waiting', 'unmatched'],
    ]);
  });

  it('waits on a punched day although nothing about the day would change yet', async () => {
    await configure({ directionRule: 'alternate' });
    await webPunch(sameer, '2026-11-02', '09:00');
    await webPunch(sameer, '2026-11-02', '09:30');
    await worked('POS-0005', '2026-11-02');
    // One added arrival leaves the day absent now, and present once the automatic check-out runs.
    expect(await look(rohan, [read('2', '2026-11-02 10:00:00', '0')])).toMatchObject({
      toImport: 0,
      toConfirm: 1,
      touchedDays: 1,
      worse: [],
    });
  });

  it('waits before a late read lengthens a colleague’s punched day', async () => {
    await webPunch(sameer, '2026-11-09', '09:00');
    await webPunch(sameer, '2026-11-09', '18:00');
    expect(await look(rohan, [read('2', '2026-11-09 23:00:00', '1')])).toMatchObject({
      toImport: 0,
      toConfirm: 1,
      touchedDays: 1,
    });
  });

  it('still asks a second person for the sender’s own reads once a colleague runs them', async () => {
    const own = [read('1', '2026-11-13 09:00:00', '0'), read('1', '2026-11-13 18:00:00', '1')];
    const done = await bring(rohan, own);
    expect(done).toMatchObject({ toImport: 0, toConfirm: 2, ownReads: 2 });
    const request = await requestFor(done.importId);
    await as(rohan, (s) => withdrawRequest(s, request.requestId, {}, { now: NOW }));
    expect((await linesOf(done.importId)).map((l) => l.waitingReason)).toEqual(['own', 'own']);
    expect(await look(kavita, own)).toMatchObject({ toImport: 0, toConfirm: 2 });
    await bring(kavita, own);
    expect(await punchesOf('POS-0003', '2026-11-13')).toEqual([]);
  });

  it('holds reads somebody brought under an id matched to them only afterwards', async () => {
    const lines = [read('950', '2026-11-17 09:00:00', '0')];
    await bring(rohan, lines);
    await as(kavita, (s) =>
      mapDeviceUser(s, { deviceId, deviceUserId: '950', personId: person('POS-0003') }),
    );
    expect(await look(kavita, lines)).toMatchObject({ toImport: 0, toConfirm: 1 });
  });

  it('asks a second person about a day whose reads were rejected, however they come back', async () => {
    const first = [read('1', '2026-11-16 09:00:00', '0')];
    const done = await bring(rohan, first);
    await reject(kavita, done.importId);
    // Another minute, another sender: the day is not an empty one any more.
    expect(await look(kavita, [read('1', '2026-11-16 09:07:00', '0')])).toMatchObject({
      toImport: 0,
      toConfirm: 1,
      touchedDays: 1,
    });
    // Released, the read may be run again, and somebody still has to confirm it.
    await release(kavita, done.importId);
    expect(await look(kavita, first)).toMatchObject({ toImport: 0, toConfirm: 1, rejected: [] });
    // Clearing reads stranded by a changed column leaves this one, and its day, where they are.
    await configure({ userColumn: 4 });
    await as(kavita, (s) => clearStaleReads(s, deviceId));
    expect((await linesOf(done.importId)).map((l) => l.status)).toEqual(['waiting']);
    await configure({ userColumn: 0 });
  });

  it('marks the day of a rejected night read although the id changes hands the next morning', async () => {
    for (const [seat, effectiveFrom] of [
      ['POS-0004', undefined],
      ['POS-0005', '2026-10-08'],
    ] as const)
      await as(kavita, (s) =>
        mapDeviceUser(s, { deviceId, deviceUserId: '960', personId: person(seat), effectiveFrom }),
      );
    const done = await bring(rohan, [read('961', '2026-10-07 09:00:00', '0')]);
    // A rejected read of the small hours of the 8th, on the shift of the 7th.
    await t.client.db.insert(attendanceDeviceLines).values({
      orgId: t.orgId,
      deviceId,
      importId: done.importId,
      lineNo: 2,
      deviceUserId: '960',
      occurredAt: ist('2026-10-08', '02:00'),
      writtenAs: '2026-10-08 02:00:00',
      columns: 'night',
      status: 'waiting',
      waitingReason: 'rejected',
      workDate: '2026-10-07',
    });
    const decided = await as(kavita, (s) =>
      decidedDays(s, [{ personId: person('POS-0005'), date: '2026-10-07' }]),
    );
    expect([...decided]).toEqual([dayKey(person('POS-0005'), '2026-10-07')]);
  });

  it('leaves no request, claim or notice behind from the trial it runs', async () => {
    const left = async () => ({
      requests: (await t.client.db.select().from(approvalRequests)).length,
      claims: (await t.client.db.select().from(attendanceHolidayClaims)).length,
      notices: (await t.client.db.select().from(notifications)).length,
    });
    const before = await left();
    // A Sunday: working the day out raises a claim for working on a day off.
    await look(rohan, dayOf(['2'], '2026-10-18'));
    expect(await left()).toEqual(before);
    await bring(rohan, dayOf(['2'], '2026-10-18'));
    expect((await left()).claims).toBeGreaterThan(before.claims);
  });

  it('lets a company stop asking for punched days only when two people say so', async () => {
    await webPunch(sameer, '2026-11-19', '09:00');
    const out = [read('2', '2026-11-19 18:00:00', '1')];
    const ask = (actor: Actor) =>
      as(actor, (s) => requestPunchedDaysRule(s, { confirmPunchedDays: false }));
    expect(await refused(ask(rohan))).toBe(true);
    await ask(kavita);
    expect(await as(kavita, (s) => deviceSettings(s))).toMatchObject({
      confirmPunchedDays: true,
      proposed: { confirmPunchedDays: false },
    });
    const [request] = await t.client.db
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.entityType, 'attendance.device_rule'),
          eq(approvalRequests.status, 'pending'),
        ),
      );
    expect(await refused(decide(kavita, request!.id))).toBe(true);
    await decide(meera, request!.id);
    expect(await as(kavita, (s) => deviceSettings(s))).toMatchObject({
      confirmPunchedDays: false,
      proposed: null,
    });
    expect(await look(rohan, out)).toMatchObject({ toImport: 1, toConfirm: 0 });
    // Still present, with half an hour less: the day comes out worse, so it waits all the same.
    await webPunch(sameer, '2026-10-14', '09:00');
    await webPunch(sameer, '2026-10-14', '18:00');
    const shorter = await look(rohan, [
      read('2', '2026-10-14 11:00:00', '1'),
      read('2', '2026-10-14 11:30:00', '0'),
    ]);
    expect(shorter).toMatchObject({ toImport: 0, toConfirm: 2 });
    expect(shorter.worse).toMatchObject([
      { date: '2026-10-14', before: 'present', after: 'present' },
    ]);
  });

  it('shows a rule change that waits for nobody or was sent back, and lets it be withdrawn', async () => {
    const settings = (actor: Actor) => as(actor, (s) => deviceSettings(s));
    const ask = (actor: Actor) =>
      as(actor, (s) => requestPunchedDaysRule(s, { confirmPunchedDays: true }));
    const withdraw = (actor: Actor, requestId: string) =>
      as(actor, (s) => withdrawRequest(s, requestId, {}, { now: NOW }));
    await ask(kavita);
    const first = (await settings(kavita)).proposed!;
    expect(first).toMatchObject({ sentBack: false, unassigned: false, mine: true });
    await as(meera, (s) =>
      sendBackRequest(s, first.requestId, { comment: 'Not yet' }, { now: NOW }),
    );
    expect((await settings(kavita)).proposed).toMatchObject({ sentBack: true, unassigned: false });
    // It is still open, so it is shown and can be taken back.
    expect(await refused(ask(kavita))).toBe(true);
    await withdraw(kavita, first.requestId);
    expect((await settings(kavita)).proposed).toBeNull();
    await withoutHrAdministrator(async () => {
      await ask(meera);
      const stuck = (await settings(meera)).proposed!;
      expect(stuck).toMatchObject({ unassigned: true, noHrAdministrator: true, mine: true });
      await withdraw(meera, stuck.requestId);
    });
  });

  it('counts every dropped read although it names only a hundred', async () => {
    // A finger held on the reader: a read a second, morning and evening.
    const burst = (hour: string) =>
      Array.from({ length: 60 }, (_, i) =>
        read('2', `2026-10-15 ${hour}:00:${String(i).padStart(2, '0')}`, '0'),
      );
    const report = await look(rohan, [...burst('09'), ...burst('18')]);
    expect(report.droppedTotal).toBe(118);
    expect(report.dropped).toHaveLength(100);
  });
});
