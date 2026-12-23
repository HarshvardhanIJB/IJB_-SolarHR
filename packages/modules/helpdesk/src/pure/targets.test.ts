import { describe, expect, it } from 'vitest';
import { activeMinutes, canReopen, readTarget } from './index';

const at = (iso: string) => new Date(iso);

describe('the help case clock', () => {
  const openedAt = at('2026-12-01T04:00:00Z');
  it('runs from opening and stops while waiting for the employee', () => {
    const clock = { openedAt, pausedMinutes: 0, waitingSince: null };
    expect(activeMinutes(clock, at('2026-12-01T06:00:00Z'))).toBe(120);
    const waiting = { openedAt, pausedMinutes: 0, waitingSince: at('2026-12-01T05:00:00Z') };
    expect(activeMinutes(waiting, at('2026-12-01T09:00:00Z'))).toBe(60);
    const resumed = { openedAt, pausedMinutes: 240, waitingSince: null };
    expect(activeMinutes(resumed, at('2026-12-01T10:00:00Z'))).toBe(120);
  });
  it('stops where it was stopped', () => {
    const stopped = {
      openedAt,
      pausedMinutes: 0,
      waitingSince: null,
      stoppedAt: at('2026-12-01T05:30:00Z'),
    };
    expect(activeMinutes(stopped, at('2026-12-09T00:00:00Z'))).toBe(90);
  });
  it('meets and breaches a target', () => {
    expect(readTarget({ targetHours: 4, doneMinutes: 200, runningMinutes: 0 }).state).toBe('met');
    expect(readTarget({ targetHours: 4, doneMinutes: 241, runningMinutes: 0 }).state).toBe(
      'breached',
    );
    expect(readTarget({ targetHours: 4, doneMinutes: null, runningMinutes: 100 }).state).toBe(
      'running',
    );
    expect(readTarget({ targetHours: 4, doneMinutes: null, runningMinutes: 200 }).state).toBe(
      'at_risk',
    );
    const late = readTarget({ targetHours: 4, doneMinutes: null, runningMinutes: 250 });
    expect(late.state).toBe('breached');
    expect(late.minutes).toBe(-10);
    expect(
      readTarget({ targetHours: 4, doneMinutes: null, runningMinutes: 200, paused: true }).state,
    ).toBe('running');
  });
  it('reopens only inside the days given', () => {
    const resolvedAt = at('2026-12-01T00:00:00Z');
    expect(canReopen({ resolvedAt, now: at('2026-12-08T00:00:00Z'), reopenDays: 7 })).toBe(true);
    expect(canReopen({ resolvedAt, now: at('2026-12-08T00:00:01Z'), reopenDays: 7 })).toBe(false);
    expect(canReopen({ resolvedAt: null, now: at('2026-12-02T00:00:00Z'), reopenDays: 7 })).toBe(
      false,
    );
  });
});
