import { describe, expect, it } from 'vitest';
import { createActivityTracker } from './user-activity';

function setup(idleMs = 180_000) {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const tracker = createActivityTracker({
    idleMs,
    now: () => now,
    setTimer: (run, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimer: (id) => void timers.delete(id as number),
  });
  const changes: boolean[] = [];
  const stop = tracker.subscribe(() => changes.push(tracker.isActive()));
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, t]) => t.at <= target)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      now = due[1].at;
      timers.delete(due[0]);
      due[1].run();
    }
    now = target;
  };
  return { tracker, changes, advance, stop, timers: () => timers.size };
}

describe('user activity (polling stops when nobody is there)', () => {
  it('is active at first, stops after the idle time with no input, and says so once', () => {
    const { tracker, changes, advance } = setup();
    expect(tracker.isActive()).toBe(true);
    advance(179_000);
    expect(tracker.isActive()).toBe(true);
    advance(2_000);
    expect(tracker.isActive()).toBe(false);
    expect(changes).toEqual([false]);
  });

  it('input pushes the stop time back, and resumes polling after it had stopped', () => {
    const { tracker, changes, advance } = setup();
    advance(120_000);
    tracker.input();
    advance(120_000); // 4 minutes in, 2 since the last input
    expect(tracker.isActive()).toBe(true);
    advance(70_000);
    expect(tracker.isActive()).toBe(false);
    tracker.input();
    expect(tracker.isActive()).toBe(true);
    expect(changes).toEqual([false, true]);
  });

  it('a hidden tab is not active; becoming visible again is', () => {
    const { tracker, advance } = setup();
    tracker.visibility(false);
    expect(tracker.isActive()).toBe(false);
    advance(10 * 60_000);
    tracker.visibility(true);
    expect(tracker.isActive()).toBe(true);
    advance(181_000);
    expect(tracker.isActive()).toBe(false);
  });

  it('keeps no timer while nobody listens, and a stream of inputs adds none', () => {
    const { tracker, stop, timers } = setup();
    expect(timers()).toBe(1);
    for (let i = 0; i < 50; i += 1) tracker.input();
    expect(timers()).toBe(1);
    stop();
    expect(timers()).toBe(0);
  });
});
