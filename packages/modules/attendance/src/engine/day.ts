import { MS_PER_MINUTE, addDays, iso, minutesBetween, zonedMs } from './time';
import { shiftSpan } from './window';
import type {
  DayInput,
  DayResult,
  DayStatus,
  DayType,
  ExplanationStep,
  Flag,
  PunchInput,
  ShiftTimes,
} from './types';

/*
 * The day engine: one person's punches, shift, policy and context for one day in, one record out.
 * A pure function: no database, no clock (the instant of the computation is an input), no
 * randomness. Calling it twice with the same input returns the same record, which is what makes
 * recomputing idempotent. Every rule that decides something appends an explanation step carrying
 * the rule version ids it used, so the screen can say why a day got its status.
 *
 * Rules, in order:
 *  1. Day type: a holiday beats a weekly off; both beat a working day.
 *  2. Punches inside the day's window are sorted; a second check-in while one is open is a
 *     duplicate (the first stays); a second check-out right after a check-out is a duplicate (the
 *     last wins); a check-out with nothing open is ignored and flagged.
 *  3. Worked time is the sum of check-in/check-out pairs minus the unpaid breaks they cover.
 *  4. Late: arrival after the shift start plus grace. Late minutes count from the shift start.
 *  5. Early leaving: departure before the shift end minus the early-leave grace.
 *  6. Thresholds: worked at least the full-day minimum is a full day, at least the half-day minimum
 *     a half day, otherwise absent. Policy may turn very late arrival or very early leaving into a
 *     half day.
 *  7. A check-in with no check-out is "in progress" until the automatic check-out time (or the end
 *     of the day's window); after that it counts nothing and is flagged `missing_out`.
 */

interface Pair {
  inn: PunchInput;
  out: PunchInput;
}

const unique = <T>(items: Iterable<T>): T[] => [...new Set(items)];

/** Overlap in milliseconds of [a0, a1) and [b0, b1). */
const overlap = (a0: number, a1: number, b0: number, b1: number): number =>
  Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

function breakIntervals(
  date: string,
  shift: ShiftTimes,
  startMs: number,
  timeZone: string,
): { from: number; to: number; paid: boolean }[] {
  return shift.breaks.map((b) => {
    let from = zonedMs(date, b.start, timeZone);
    if (from < startMs) from = zonedMs(addDays(date, 1), b.start, timeZone);
    let to = zonedMs(date, b.end, timeZone);
    while (to <= from) to += 24 * 60 * MS_PER_MINUTE;
    return { from, to, paid: b.paid };
  });
}

export function computeDay(input: DayInput): DayResult {
  const { policy, date, timeZone } = input;
  const nowMs = Date.parse(input.now);
  const fromMs = Date.parse(input.window.from);
  const toMs = Date.parse(input.window.to);
  const steps: ExplanationStep[] = [];
  const flags = new Set<Flag>();
  const used = new Set<string>();
  const step = (
    code: string,
    params: ExplanationStep['params'] = {},
    versionIds: readonly string[] = [],
  ) => {
    steps.push({ code, params, versionIds: [...versionIds] });
    for (const v of versionIds) used.add(v);
  };

  // 1. Day type ---------------------------------------------------------------------------------
  const dayType: DayType = input.holiday ? 'holiday' : input.weeklyOff ? 'weekly_off' : 'working';
  step('day_type', { type: dayType, label: input.holiday?.label ?? '' });

  const shift = input.shift;
  const span = shift ? shiftSpan(date, shift, timeZone) : null;
  const breaks = shift && span ? breakIntervals(date, shift, span.startMs, timeZone) : [];
  const unpaidBreakMs = breaks.filter((b) => !b.paid).reduce((sum, b) => sum + (b.to - b.from), 0);
  const expectedMinutes = span
    ? Math.max(0, Math.floor((span.endMs - span.startMs - unpaidBreakMs) / MS_PER_MINUTE))
    : 0;
  if (shift && span) {
    step('shift', {
      code: shift.code,
      start: shift.start,
      end: shift.end,
      crossesMidnight: span.crossesMidnight,
    });
  } else {
    flags.add('no_roster');
    step('no_roster');
  }

  // 2. Punches ----------------------------------------------------------------------------------
  const sorted = input.punches
    .filter((p) => {
      const t = Date.parse(p.at);
      return t >= fromMs && t < toMs;
    })
    .slice()
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  const pairs: Pair[] = [];
  let open: PunchInput | null = null;
  let duplicateIns = 0;
  let duplicateOuts = 0;
  let strayOuts = 0;
  for (const p of sorted) {
    if (p.direction === 'in') {
      if (open) duplicateIns += 1;
      else open = p;
    } else if (open) {
      pairs.push({ inn: open, out: p });
      open = null;
    } else if (pairs.length > 0) {
      // The automatic check-out never replaces one a person made, whenever theirs arrives.
      if (p.source === 'system' && pairs.at(-1)!.out.source !== 'system') continue;
      pairs[pairs.length - 1]!.out = p;
      duplicateOuts += 1;
    } else {
      strayOuts += 1;
    }
  }
  if (duplicateIns > 0) {
    flags.add('duplicate_in');
    step('duplicate_in', { count: duplicateIns });
  }
  if (duplicateOuts > 0) {
    flags.add('duplicate_out');
    step('duplicate_out', { count: duplicateOuts });
  }
  if (strayOuts > 0) {
    flags.add('out_without_in');
    step('out_without_in', { count: strayOuts });
  }

  // Open check-in: still running, or never closed.
  let inProgress = false;
  let autoCheckoutAt: string | null = null;
  let runningEndMs: number | null = null;
  if (open) {
    const autoMs =
      policy.autoCheckoutEnabled && span
        ? span.endMs + policy.autoCheckoutDelayMinutes * MS_PER_MINUTE
        : null;
    if (autoMs !== null) autoCheckoutAt = iso(autoMs);
    const closeAt = autoMs ?? toMs;
    if (nowMs < closeAt) {
      inProgress = true;
      runningEndMs = Math.max(Date.parse(open.at), Math.min(nowMs, toMs));
      flags.add('in_progress');
      step('in_progress', {});
    } else {
      flags.add('missing_out');
      step('missing_out', { autoCheckout: autoMs !== null });
      if (autoMs !== null) flags.add('auto_checkout_pending');
    }
  }

  // 3. Worked time ------------------------------------------------------------------------------
  const intervals: [number, number][] = pairs.map((pair) => [
    Date.parse(pair.inn.at),
    Date.parse(pair.out.at),
  ]);
  if (open && runningEndMs !== null) intervals.push([Date.parse(open.at), runningEndMs]);
  let workedMs = 0;
  for (const [a, b] of intervals) {
    workedMs += b - a;
    for (const brk of breaks) if (!brk.paid) workedMs -= overlap(a, b, brk.from, brk.to);
  }
  const punchWorkedMinutes = Math.max(0, Math.floor(workedMs / MS_PER_MINUTE));
  const firstInPunch = pairs[0]?.inn ?? open;
  const lastOutPunch = pairs.length > 0 ? pairs[pairs.length - 1]!.out : null;
  const validPunches = [...pairs.flatMap((p) => [p.inn, p.out]), ...(open ? [open] : [])];
  if (intervals.length > 0) {
    step('worked', { pairs: pairs.length, minutes: punchWorkedMinutes });
  }
  if (validPunches.some((p) => p.source === 'regularisation') || input.markers.length > 0) {
    flags.add('regularised');
  }
  if (validPunches.some((p) => p.locationStatus === 'outside')) {
    flags.add('outside_boundary');
    step('outside_boundary');
  }
  if (pairs.some((p) => p.out.source === 'system')) {
    flags.add('auto_checkout');
    step('auto_checkout');
  }

  // 4./5. Late and early ------------------------------------------------------------------------
  let lateMinutes = 0;
  let earlyMinutes = 0;
  const firstInMs = firstInPunch ? Date.parse(firstInPunch.at) : null;
  if (span && firstInMs !== null && dayType === 'working') {
    const after = minutesBetween(span.startMs, firstInMs);
    if (after > policy.graceMinutes) {
      lateMinutes = after;
      flags.add('late');
      step('late', { lateMinutes: after, graceMinutes: policy.graceMinutes }, policy.versionIds);
    } else if (after > 0) {
      step(
        'within_grace',
        { minutes: after, graceMinutes: policy.graceMinutes },
        policy.versionIds,
      );
    }
  }
  const lastOutMs = lastOutPunch ? Date.parse(lastOutPunch.at) : null;
  if (span && lastOutMs !== null && !open && dayType === 'working') {
    const before = minutesBetween(lastOutMs, span.endMs);
    if (before > policy.earlyLeaveGraceMinutes) {
      earlyMinutes = before;
      flags.add('early_leaving');
      step(
        'early_leaving',
        { earlyMinutes: before, graceMinutes: policy.earlyLeaveGraceMinutes },
        policy.versionIds,
      );
    }
  }

  // 6. Status -----------------------------------------------------------------------------------
  const dayOver = span ? nowMs >= span.endMs : nowMs >= toMs;
  const marker = input.markers[0] ?? null;
  const presence = marker ? marker.kind : (firstInPunch?.kind ?? 'office');
  const presentStatus = (): DayStatus =>
    presence === 'wfh' ? 'work_from_home' : presence === 'on_duty' ? 'on_duty' : 'present';
  let workedMinutes = punchWorkedMinutes;
  let status: DayStatus;

  if (dayType !== 'working') {
    status = dayType === 'holiday' ? 'holiday' : 'weekly_off';
    if (marker && punchWorkedMinutes < expectedMinutes) workedMinutes = expectedMinutes;
    if (workedMinutes > 0 || marker) {
      flags.add(dayType === 'holiday' ? 'worked_on_holiday' : 'worked_on_weekly_off');
      step('worked_on_off_day', { kind: dayType, minutes: workedMinutes });
    }
  } else if (input.leave && input.leave.portion === 'full') {
    status = 'on_leave';
    step('leave', { portion: 'full', label: input.leave.label });
    if (workedMinutes > 0) flags.add('worked_on_leave');
  } else if (marker) {
    status = presentStatus();
    if (punchWorkedMinutes < expectedMinutes) workedMinutes = expectedMinutes;
    step('marker', { kind: marker.kind, creditedMinutes: workedMinutes });
  } else {
    const halfLeave = input.leave && input.leave.portion !== 'full' ? input.leave : null;
    let outcome: 'full' | 'half' | 'none';
    if (inProgress) {
      outcome = 'full';
      step('provisional', {});
    } else if (workedMinutes >= policy.fullDayMinMinutes) outcome = 'full';
    else if (workedMinutes >= policy.halfDayMinMinutes) outcome = 'half';
    else outcome = 'none';
    if (!inProgress) {
      step(
        'thresholds',
        {
          workedMinutes,
          fullDayMinMinutes: policy.fullDayMinMinutes,
          halfDayMinMinutes: policy.halfDayMinMinutes,
          outcome,
        },
        policy.versionIds,
      );
      if (outcome !== 'full' && workedMinutes > 0) flags.add('below_minimum_hours');
    }
    if (halfLeave) {
      step('leave', { portion: halfLeave.portion, label: halfLeave.label });
      flags.add('half_day_leave');
      // The leave covers the other half: a half day worked completes the day.
      outcome = workedMinutes >= policy.halfDayMinMinutes || inProgress ? 'full' : 'half';
    } else {
      if (
        outcome === 'full' &&
        policy.lateHalfDayAfterMinutes > 0 &&
        lateMinutes >= policy.lateHalfDayAfterMinutes
      ) {
        outcome = 'half';
        flags.add('half_day_late');
        step(
          'half_day_late',
          { lateMinutes, afterMinutes: policy.lateHalfDayAfterMinutes },
          policy.versionIds,
        );
      }
      if (
        outcome === 'full' &&
        policy.earlyHalfDayBeforeMinutes > 0 &&
        earlyMinutes >= policy.earlyHalfDayBeforeMinutes
      ) {
        outcome = 'half';
        flags.add('half_day_early');
        step(
          'half_day_early',
          { earlyMinutes, beforeMinutes: policy.earlyHalfDayBeforeMinutes },
          policy.versionIds,
        );
      }
    }
    status = outcome === 'full' ? presentStatus() : outcome === 'half' ? 'half_day' : 'absent';
    if (status === 'absent' && !dayOver && intervals.length === 0 && !open) {
      flags.add('not_in_yet');
      step('not_in_yet');
    }
  }

  // Statutory limits: flags only, they never change the status.
  const limits = input.limits;
  if (limits && workedMinutes > 0) {
    if (limits.dailyMinutes !== null && workedMinutes > limits.dailyMinutes) {
      flags.add('over_daily_hours');
      step(
        'over_daily_hours',
        { workedMinutes, limitMinutes: limits.dailyMinutes },
        limits.versionIds,
      );
    }
    if (limits.spreadOverMinutes !== null && firstInMs !== null && lastOutMs !== null) {
      const spread = minutesBetween(firstInMs, lastOutMs);
      if (spread > limits.spreadOverMinutes) {
        flags.add('over_spread_over');
        step(
          'over_spread_over',
          { spreadMinutes: spread, limitMinutes: limits.spreadOverMinutes },
          limits.versionIds,
        );
      }
    }
  }

  step('status', { status });

  return {
    date,
    status,
    dayType,
    holidayLabel: input.holiday?.label ?? null,
    expectedMinutes,
    workedMinutes,
    lateMinutes,
    earlyMinutes,
    firstIn: firstInPunch?.at ?? null,
    lastOut: lastOutPunch?.at ?? null,
    flags: [...flags],
    explanation: steps,
    versionIds: unique(used).sort(),
    autoCheckoutAt,
    offDayWork:
      dayType === 'working' || workedMinutes <= 0 ? null : { kind: dayType, workedMinutes },
    dependsOnNow: inProgress || !dayOver,
  };
}
