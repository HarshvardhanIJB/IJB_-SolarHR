/*
 * The clock of an ordinary help case. It runs from the moment the case is opened, stops while the
 * case waits for the employee (and while it is resolved), and is read in whole minutes. Targets are
 * hours from the category and priority settings.
 */

export interface CaseClock {
  openedAt: Date;
  /** Minutes already spent waiting for the employee or resolved. */
  pausedMinutes: number;
  waitingSince: Date | null;
  /** Where the clock stopped, for a resolved case. */
  stoppedAt?: Date | null;
}

const MINUTE = 60_000;

/** Minutes the clock has run at `now`. */
export function activeMinutes(clock: CaseClock, now: Date): number {
  const end = clock.stoppedAt ?? now;
  let minutes = (end.getTime() - clock.openedAt.getTime()) / MINUTE - clock.pausedMinutes;
  if (clock.waitingSince && !clock.stoppedAt)
    minutes -= (now.getTime() - clock.waitingSince.getTime()) / MINUTE;
  return Math.max(0, Math.floor(minutes));
}

export type TargetState = 'met' | 'breached' | 'running' | 'at_risk';

export interface TargetReading {
  state: TargetState;
  /** Minutes left (negative once past the target) while running; the minutes taken once done. */
  minutes: number;
}

/** Close to its target: the last fifth of the time. */
const AT_RISK_FRACTION = 0.2;

/**
 * Reads one target. `doneMinutes` is the clock reading when the thing was done (the first reply, the
 * resolution) or null while it is still to do, in which case `runningMinutes` is the clock now.
 */
export function readTarget(input: {
  targetHours: number;
  doneMinutes: number | null;
  runningMinutes: number;
  paused?: boolean;
}): TargetReading {
  const target = input.targetHours * 60;
  if (input.doneMinutes !== null) {
    return { state: input.doneMinutes <= target ? 'met' : 'breached', minutes: input.doneMinutes };
  }
  const left = target - input.runningMinutes;
  if (left < 0) return { state: 'breached', minutes: left };
  if (!input.paused && left <= target * AT_RISK_FRACTION)
    return { state: 'at_risk', minutes: left };
  return { state: 'running', minutes: left };
}

export function canReopen(input: {
  resolvedAt: Date | null;
  now: Date;
  reopenDays: number;
}): boolean {
  if (!input.resolvedAt) return false;
  return input.now.getTime() <= input.resolvedAt.getTime() + input.reopenDays * 86_400_000;
}
