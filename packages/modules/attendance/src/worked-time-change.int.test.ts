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
import { registerPeriodLock, resetSeams } from './seams';
import { seedAttendanceForTest } from './testing';
import { applyAutomaticCheckoutRule } from './worked-time-change';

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
    registerPeriodLock((_s, query) => Promise.resolve(query.date === CLOSED));
  }, 180_000);
  afterAll(async () => {
    resetSeams();
    await t?.drop();
  });

  it('would stay wrong under an ordinary recompute, since no input changed', async () => {
    const summary = await system((s) =>
      recomputeDays(s, { personIds: [person()], from: OPEN, to: OPEN, now: NOW }),
    );
    expect(summary).toMatchObject({ written: 0, unchanged: 1 });
    expect((await record(OPEN)).lastOutAt).toEqual(ist(OPEN, '18:00'));
  });

  it('works the open day out again and says why, and leaves the closed day', async () => {
    const done = await system((s) => applyAutomaticCheckoutRule(s, { now: NOW }));
    expect(done).toEqual({ affected: 1, changed: 1, closed: 1 });
    expect((await record(OPEN)).lastOutAt).toEqual(ist(OPEN, '16:00'));
    expect((await record(OPEN)).workedMinutes).toBe(360);
    expect((await record(CLOSED)).lastOutAt).toEqual(ist(CLOSED, '18:00'));
    const audits = await t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'attendance.day.recomputed'));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.metadata).toMatchObject({
      reason: 'automatic_checkout_rule',
      workDate: OPEN,
    });
    expect(audits[0]!.before).toMatchObject({ workedMinutes: 480 });
    expect(audits[0]!.after).toMatchObject({ workedMinutes: 360 });
  });

  it('changes nothing the second time', async () => {
    const again = await system((s) => applyAutomaticCheckoutRule(s, { now: NOW }));
    expect(again).toMatchObject({ changed: 0 });
    expect(
      await t.client.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'attendance.day.recomputed')),
    ).toHaveLength(1);
  });
});
