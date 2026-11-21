import { recomputeDays } from '@solarhr/module-attendance';
import type { ScopedSession } from '@solarhr/core';
import { addDays, daysBetween } from './pure';
import { now as clockNow } from './clock';
import { orgToday } from './person';

/** Attendance recomputes at most this many days in one call. */
const CHUNK_DAYS = 62;
const CHUNK_PEOPLE = 50;

/**
 * Tells attendance to recompute the days of people between two dates after leave or a holiday
 * changed. Days after today are not computed yet (the nightly job picks them up when they arrive);
 * a closed period is left alone by attendance itself. Safe to call twice.
 */
export async function recomputeAttendance(
  s: ScopedSession,
  input: { personIds: readonly string[]; from: string; to: string; now?: Date },
): Promise<{ written: number }> {
  const ids = [...new Set(input.personIds)];
  if (ids.length === 0) return { written: 0 };
  const today = await orgToday(s, input.now);
  const to = input.to > today ? today : input.to;
  if (to < input.from) return { written: 0 };
  let written = 0;
  for (let from = input.from; from <= to; from = addDays(from, CHUNK_DAYS)) {
    const chunkTo = daysBetween(from, to) >= CHUNK_DAYS ? addDays(from, CHUNK_DAYS - 1) : to;
    for (let i = 0; i < ids.length; i += CHUNK_PEOPLE) {
      const summary = await recomputeDays(s, {
        personIds: ids.slice(i, i + CHUNK_PEOPLE),
        from,
        to: chunkTo,
        now: input.now ?? clockNow(),
      });
      written += summary.written;
    }
  }
  return { written };
}
