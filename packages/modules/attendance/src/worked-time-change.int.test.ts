import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { attendanceDailyRecords, attendancePunches, auditLog } from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { recomputeDays } from './compute';
import { zonedMs } from './engine';
import { registerClosedDaysProvider } from './device-seams';
import { resetSeams } from './seams';
import { seedAttendanceForTest } from './testing';
import {
  applyAutomaticCheckoutRule,
  releaseAutomaticCheckoutRule,
  releaseWorseDays,
} from './worked-time-change';

/*
 * The release step for the check-out rule: a stored day that still shows the automatic time is put
 * right and audited, a closed day is left, and a second run finds nothing to change.
 */

const gate = await databaseTestGate();
const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));
const NOW = ist('2026-11-20', '12:00');
const OPEN = '2026-11-16';
const CLOSED = '2026-11-17';

describe.skipIf(!gate.available)('automatic check-out rule at release (database)', () => {
  let t: SeededTestDatabase;
  const person = () => t.id('person:POS-0005');
  const system = <R>(work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, systemActor(t.orgId), work);
  const record = async (date: string) => {
    const [row] = await t.client.db
      .select()
      .from(attendanceDailyRecords)
      .where(
        and(
          eq(attendanceDailyRecords.personId, person()),
          eq(attendanceDailyRecords.workDate, date),
        ),
      );
    return row!;
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedAttendanceForTest(t);
    for (const date of [OPEN, CLOSED]) {
      await t.client.db.insert(attendancePunches).values(
        (
          [
            ['in', '09:00', 'web', `own:in:${date}`],
            ['out', '18:00', 'system', `auto:${person()}:${date}`],
            ['out', '16:00', 'regularisation', `own:out:${date}`],
          ] as const
        ).map(([direction, time, source, idempotencyKey]) => ({
          orgId: t.orgId,
          personId: person(),
          punchedAt: ist(date, time),
          direction,
          source,
          idempotencyKey,
        })),
      );
      await system((s) =>
        recomputeDays(s, { personIds: [person()], from: date, to: date, now: NOW }),
      );
      // As the engine before the change stored it: the automatic time, under today's input hash.
      await t.client.db
        .update(attendanceDailyRecords)
        .set({ lastOutAt: ist(date, '18:00'), workedMinutes: 480 })
        .where(eq(attendanceDailyRecords.id, (await record(date)).id));
    }
  }, 180_000);
  afterAll(async () => {
    registerClosedDaysProvider(null);
    resetSeams();
    await t?.drop();
  });
  let untouched: unknown;

  it('refuses to run where closed periods are not known', async () => {
    registerClosedDaysProvider(null);
    await expect(releaseAutomaticCheckoutRule(t.client.db, t.orgId)).rejects.toThrow(
      'period close',
    );
    registerClosedDaysProvider((_s, query) =>
      Promise.resolve(new Map(query.personIds.map((id) => [id, new Set([CLOSED])]))),
    );
    untouched = await record(CLOSED);
  });

  it('would stay wrong under an ordinary recompute, since no input changed', async () => {
    const summary = await system((s) =>
      recomputeDays(s, { personIds: [person()], from: OPEN, to: OPEN, now: NOW }),
    );
    expect(summary).toMatchObject({ written: 0, unchanged: 1 });
    expect((await record(OPEN)).lastOutAt).toEqual(ist(OPEN, '18:00'));
  });

  it('works the open day out again and says why, and leaves the closed day', async () => {
    // Nine to four is six hours: a half day at this grade's minimum, so the day is listed.
    const done = await releaseAutomaticCheckoutRule(t.client.db, t.orgId);
    expect(done).toMatchObject({ affected: 1, changed: 1, closed: 1 });
    expect((await record(OPEN)).lastOutAt).toEqual(ist(OPEN, '16:00'));
    expect((await record(OPEN)).workedMinutes).toBe(360);
    expect(await record(CLOSED)).toEqual(untouched);
    const audits = await t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'attendance.day.recomputed'));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.metadata).toMatchObject({
      reason: 'The real check-out now stands in place of the automatic one',
      workDate: OPEN,
    });
    const worse = await system((s) => releaseWorseDays(s));
    expect(worse).toHaveLength(done.worse);
    expect(audits[0]!.before).toMatchObject({ workedMinutes: 480 });
    expect(audits[0]!.after).toMatchObject({ workedMinutes: 360 });
  });

  it('finds nothing and writes nothing the second time', async () => {
    const stored = await record(OPEN);
    const again = await system((s) => applyAutomaticCheckoutRule(s, { now: NOW }));
    expect(again).toMatchObject({ affected: 0, changed: 0 });
    expect(await record(OPEN)).toEqual(stored);
    expect(
      await t.client.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'attendance.day.recomputed')),
    ).toHaveLength(1);
  });

  /** A day stored before the change: a person's own check-out, then the automatic one. */
  const stored = async (date: string) => {
    await t.client.db.insert(attendancePunches).values(
      (
        [
          ['in', '09:00', 'web'],
          ['out', '16:00', 'regularisation'],
          ['out', '18:00', 'system'],
        ] as const
      ).map(([direction, time, source]) => ({
        orgId: t.orgId,
        personId: person(),
        punchedAt: ist(date, time),
        direction,
        source,
        idempotencyKey:
          source === 'system' ? `auto:${person()}:${date}` : `own:${direction}:${date}`,
      })),
    );
    const like = await record(OPEN);
    await t.client.db.insert(attendanceDailyRecords).values({
      ...like,
      id: randomUUID(),
      workDate: date,
      firstInAt: ist(date, '09:00'),
      lastOutAt: ist(date, '18:00'),
    });
  };

  it('lists a day it could not work out, instead of leaving it unsaid', async () => {
    // Before the attendance policy starts, so no run can work the day out.
    const early = '2026-03-10';
    await stored(early);
    const done = await system((s) => applyAutomaticCheckoutRule(s, { now: NOW }));
    expect(done).toMatchObject({ affected: 1, changed: 0, skipped: 1, left: 0 });
    expect(await system((s) => releaseWorseDays(s))).toContainEqual(
      expect.objectContaining({ date: early, after: null }),
    );
  });

  it('works out no more than its limit, newest first, and lists the rest', async () => {
    const newer = '2026-11-12';
    await stored(newer);
    // The newer day and the one before the policy are open; only the newer is within the limit.
    const done = await system((s) => applyAutomaticCheckoutRule(s, { now: NOW, limit: 1 }));
    expect(done).toMatchObject({ affected: 2, changed: 1, skipped: 0, left: 1 });
    expect((await record(newer)).lastOutAt).toEqual(ist(newer, '16:00'));
    // Told twice by now, listed once.
    const listed = await system((s) => releaseWorseDays(s));
    expect(listed.filter((x) => x.date === '2026-03-10')).toHaveLength(1);
  });
});
