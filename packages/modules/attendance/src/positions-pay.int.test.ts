import { describe, expect, it } from 'vitest';
import { asc, eq } from '@solarhr/db/orm';
import { attendanceDailyRecords, attendancePositions, attendancePunches } from '@solarhr/db';
import { withScope, type Actor } from '@solarhr/core';
import { databaseTestGate, createSeededTestDatabase } from '@solarhr/core/testing';
import {
  acceptLocationNotice,
  punch,
  recomputeForPeople,
  recordCheckIn,
  runLocationRetentionSweep,
  saveBoundary,
  zonedMs,
  LOCATION_NOTICE_VERSION,
} from './index';
import { checkLocationFromOctober, retentionOf } from './positions.fixture';
import { grantRole, seedAttendanceForTest } from './testing';

/*
 * Keeping where attendance happened changes no payable day. One week is run twice, on two fresh
 * databases: once with nothing stored (the notice not accepted), once with positions and a
 * check-in stored and then swept away. The day records and every punch's result are the same, and
 * are what they were before positions were kept.
 */

const gate = await databaseTestGate();
const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));
const OFFICE = { lat: 18.5204, lng: 73.8567, accuracyM: 12 };
const AWAY = { lat: 18.62, lng: 73.95, accuracyM: 25 };

const WEEK = [
  { date: '2026-10-05', position: OFFICE, kind: 'office' },
  { date: '2026-10-06', position: AWAY, kind: 'office' },
  { date: '2026-10-07', position: null, kind: 'office' },
  { date: '2026-10-08', position: AWAY, kind: 'on_duty' },
  { date: '2026-10-09', position: AWAY, kind: 'wfh' },
] as const;

async function runWeek(keep: boolean) {
  const t = await createSeededTestDatabase();
  try {
    await seedAttendanceForTest(t);
    await checkLocationFromOctober(t, { L4: 'flag', L5: 'flag' });
    const sameer: Actor = await grantRole(t, 'employee', 'employee');
    const kavita = await t.actor('hradmin');
    const personId = t.id('person:POS-0005');
    const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
      withScope(t.client.db, actor, work);
    await as(kavita, (s) =>
      saveBoundary(s, {
        locationId: t.id('location:PUN-HO'),
        centreLat: OFFICE.lat,
        centreLng: OFFICE.lng,
        radiusM: 150,
      }),
    );
    await retentionOf(t, 30);
    if (keep) {
      await as(sameer, (s) =>
        acceptLocationNotice(
          s,
          { text: 'The notice as shown.', retentionDays: 30, version: LOCATION_NOTICE_VERSION },
          { now: ist('2026-10-05', '08:00') },
        ),
      );
    }
    for (const day of WEEK) {
      for (const [direction, time] of [
        ['in', '09:00'],
        ['out', '18:00'],
      ] as const) {
        await as(sameer, (s) =>
          punch(
            s,
            {
              idempotencyKey: `week-${day.date}-${direction}`,
              source: 'phone',
              kind: day.kind,
              ...(day.position ? { position: day.position } : {}),
            },
            { now: ist(day.date, time) },
          ),
        );
        if (keep && direction === 'in' && day.kind === 'on_duty') {
          await as(sameer, (s) =>
            recordCheckIn(
              s,
              { idempotencyKey: 'week-check-in', place: 'Demo yard', position: AWAY },
              { now: ist(day.date, '12:00') },
            ),
          );
        }
      }
    }
    const stored = (await t.client.db.select().from(attendancePositions)).length;
    if (keep) await runLocationRetentionSweep(t.client.db, { now: ist('2026-11-20', '09:00') });
    await as(kavita, (s) =>
      recomputeForPeople(
        s,
        { personIds: [personId], from: WEEK[0].date, to: WEEK.at(-1)!.date },
        { now: ist('2026-10-12', '10:00') },
      ),
    );
    const records = await t.client.db
      .select()
      .from(attendanceDailyRecords)
      .where(eq(attendanceDailyRecords.personId, personId))
      .orderBy(asc(attendanceDailyRecords.workDate));
    const punches = await t.client.db
      .select()
      .from(attendancePunches)
      .orderBy(asc(attendancePunches.punchedAt));
    return {
      stored,
      days: records.map((r) => ({
        date: r.workDate,
        status: r.status,
        worked: r.workedMinutes,
        late: r.lateMinutes,
        early: r.earlyMinutes,
        flags: [...r.flags].sort(),
        explanation: r.explanation.map((step) => step.code),
      })),
      punches: punches.map((p) => ({
        status: p.locationStatus,
        distance: p.locationDistanceM,
        accuracy: p.locationAccuracyM,
      })),
    };
  } finally {
    await t.drop();
  }
}

describe.skipIf(!gate.available)('positions and payable days (database)', () => {
  it('a week’s attendance is the same with positions kept, swept, or never stored', async () => {
    const without = await runWeek(false);
    const withPositions = await runWeek(true);
    expect(without.stored).toBe(0);
    // Two punches each of the office days with a reading and of the field day, and the check-in.
    expect(withPositions.stored).toBe(7);
    expect(withPositions.days).toEqual(without.days);
    expect(withPositions.punches).toEqual(without.punches);

    expect(without.days.map((d) => [d.date, d.status, d.worked])).toEqual([
      ['2026-10-05', 'present', 480],
      ['2026-10-06', 'present', 480],
      ['2026-10-07', 'present', 480],
      ['2026-10-08', 'on_duty', 480],
      ['2026-10-09', 'work_from_home', 480],
    ]);
    expect(without.days[1]!.flags).toContain('outside_boundary');
    expect(without.punches.map((p) => p.status)).toEqual([
      'inside',
      'inside',
      'outside',
      'outside',
      'unavailable',
      'unavailable',
      'not_checked',
      'not_checked',
      'not_checked',
      'not_checked',
    ]);
  }, 480_000);
});
