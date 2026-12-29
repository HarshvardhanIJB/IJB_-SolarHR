import { randomUUID } from 'node:crypto';
import { and, eq, gte, inArray, lte } from '@solarhr/db/orm';
import { attendanceDailyRecords, attendancePunches } from '@solarhr/db';
import { getFieldCipher, ScopedSession, systemActor } from '@solarhr/core';
import { recomputeDays } from './compute';
import { dayKey } from './device-seams';

/*
 * What a set of device reads would do to each day (status, lateness, hours), found by doing it: the punches are
 * written and the days worked out inside a savepoint that is always rolled back, so the answer is
 * the ordinary computation's own and nothing of it is kept.
 */

export interface DayEffect {
  personId: string;
  date: string;
  /** The status without the reads; null when the day cannot be worked out. */
  before: string | null;
  after: string | null;
  /** The reads add late minutes, or take worked minutes away, whatever the status does. */
  later: boolean;
  shorter: boolean;
}

export interface TrialRead {
  personId: string;
  workDate: string;
  at: Date;
  direction: 'in' | 'out';
}

/** A better day has a higher rank; off days and leave are not ranked against worked ones. */
export const statusRank = (status: string): number =>
  status === 'absent' ? 1 : status === 'half_day' ? 2 : 3;

class RolledBack extends Error {}

export async function dayEffects(
  s: ScopedSession,
  reads: readonly TrialRead[],
  now: Date,
): Promise<DayEffect[]> {
  if (reads.length === 0) return [];
  const days = new Map(reads.map((r) => [dayKey(r.personId, r.workDate), r]));
  const people = [...new Set(reads.map((r) => r.personId))];
  const dates = [...new Set(reads.map((r) => r.workDate))].sort();
  const figures = async (session: ScopedSession) =>
    new Map(
      (
        await session.tx
          .select({
            personId: attendanceDailyRecords.personId,
            date: attendanceDailyRecords.workDate,
            status: attendanceDailyRecords.status,
            lateMinutes: attendanceDailyRecords.lateMinutes,
            workedMinutes: attendanceDailyRecords.workedMinutes,
          })
          .from(attendanceDailyRecords)
          .where(
            and(
              eq(attendanceDailyRecords.orgId, s.actor.orgId),
              inArray(attendanceDailyRecords.personId, people),
              gte(attendanceDailyRecords.workDate, dates[0]!),
              lte(attendanceDailyRecords.workDate, dates.at(-1)!),
            ),
          )
      ).map((r) => [dayKey(r.personId, r.date), r]),
    );
  const effects: DayEffect[] = [];
  try {
    await s.tx.transaction(async (inner) => {
      const trial = new ScopedSession(inner, systemActor(s.actor.orgId), getFieldCipher());
      const workOut = async () => {
        for (const date of dates) {
          const ids = [...new Set(reads.filter((r) => r.workDate === date).map((r) => r.personId))];
          await recomputeDays(trial, { personIds: ids, from: date, to: date, now });
        }
      };
      // A day nobody has worked out yet is worked out first, so before and after compare.
      await workOut();
      const before = await figures(trial);
      for (let i = 0; i < reads.length; i += 500)
        await trial.tx.insert(attendancePunches).values(
          reads.slice(i, i + 500).map((r) => ({
            orgId: s.actor.orgId,
            personId: r.personId,
            punchedAt: r.at,
            direction: r.direction,
            kind: 'office',
            source: 'device',
            idempotencyKey: `trial:${randomUUID()}`,
          })),
        );
      await workOut();
      const after = await figures(trial);
      for (const [key, r] of days) {
        const [was, is] = [before.get(key), after.get(key)];
        effects.push({
          personId: r.personId,
          date: r.workDate,
          before: was?.status ?? null,
          after: is?.status ?? null,
          later: !!was && !!is && is.lateMinutes > was.lateMinutes,
          shorter: !!was && !!is && is.workedMinutes < was.workedMinutes,
        });
      }
      throw new RolledBack();
    });
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error;
  }
  return effects;
}
