import { describe, expect, it } from 'vitest';
import { createActivityGate, type RuntimeHandle } from './quiet';
import { createWakeServer, tokensMatch } from './wake-server';

/** A controllable clock and timer: `advance(ms)` runs the timers that fall due. */
function fakeTime() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    setTimer: (run: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimer: (id: unknown) => void timers.delete(id as number),
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = due[1].at;
        timers.delete(due[0]);
        due[1].run();
        await new Promise((resolve) => setImmediate(resolve));
      }
      now = target;
    },
  };
}

const MIN = 60_000;

function harness(idleMinutes = 5) {
  const time = fakeTime();
  const log: string[] = [];
  const events: string[] = [];
  const gate = createActivityGate({
    idleMs: idleMinutes * MIN,
    now: time.now,
    setTimer: time.setTimer,
    clearTimer: time.clearTimer,
    log: (line) => log.push(line),
    start: async (reason) => {
      events.push(`start:${reason}`);
      const handle: RuntimeHandle = {
        stop: async () => {
          events.push('stop');
        },
      };
      return handle;
    },
  });
  return { time, log, events, gate };
}

describe('activity gate (quiet when idle)', () => {
  it('starts on the first touch, keeps working while touched, and stops after the idle time', async () => {
    const { time, events, gate, log } = harness(5);
    expect(gate.state()).toBe('stopped');
    expect(await gate.touch('wake call')).toBe('started');
    expect(gate.state()).toBe('running');

    await time.advance(4 * MIN);
    expect(await gate.touch()).toBe('extended');
    await time.advance(4 * MIN); // 8 minutes since the start, 4 since the last touch
    expect(gate.state()).toBe('running');

    await time.advance(2 * MIN); // 6 minutes since the last touch
    expect(gate.state()).toBe('stopped');
    expect(events).toEqual(['start:wake call', 'stop']);
    expect(log.some((line) => line.includes('quiet') && line.includes('can sleep'))).toBe(true);
    expect(log.some((line) => line.includes('waking'))).toBe(true);
  });

  it('wakes again after it went quiet', async () => {
    const { time, events, gate } = harness(2);
    await gate.touch('one');
    await time.advance(3 * MIN);
    expect(gate.state()).toBe('stopped');
    await gate.touch('two');
    expect(gate.state()).toBe('running');
    expect(events).toEqual(['start:one', 'stop', 'start:two']);
  });

  it('never runs two starts at once, however many calls arrive together', async () => {
    const { events, gate } = harness();
    const results = await Promise.all([gate.touch('a'), gate.touch('b'), gate.touch('c')]);
    expect(results.filter((r) => r === 'started')).toHaveLength(1);
    expect(events).toEqual(['start:a']);
  });

  it('a call that arrives while stopping starts it again afterwards', async () => {
    const time = fakeTime();
    const events: string[] = [];
    let releaseStop: () => void = () => undefined;
    const gate = createActivityGate({
      idleMs: MIN,
      now: time.now,
      setTimer: time.setTimer,
      clearTimer: time.clearTimer,
      log: () => undefined,
      start: async () => {
        events.push('start');
        return {
          stop: () =>
            new Promise<void>((resolve) => {
              events.push('stopping');
              releaseStop = () => {
                events.push('stopped');
                resolve();
              };
            }),
        };
      },
    });
    await gate.touch();
    await time.advance(2 * MIN); // idle: the stop begins and waits
    expect(gate.state()).toBe('running'); // not stopped until the stop has finished
    const late = gate.touch('late');
    releaseStop();
    await late;
    expect(events).toEqual(['start', 'stopping', 'stopped', 'start']);
    expect(gate.state()).toBe('running');
  });

  it('shutdown stops a running runtime once', async () => {
    const { events, gate } = harness();
    await gate.touch();
    await gate.shutdown();
    await gate.shutdown();
    expect(events).toEqual(['start:call', 'stop']);
  });
});

describe('wake endpoint', () => {
  it('compares tokens in constant time and rejects missing or wrong ones', () => {
    expect(tokensMatch('abcdefghijklmnop', 'abcdefghijklmnop')).toBe(true);
    expect(tokensMatch('abcdefghijklmnoq', 'abcdefghijklmnop')).toBe(false);
    expect(tokensMatch('short', 'abcdefghijklmnop')).toBe(false);
    expect(tokensMatch(undefined, 'abcdefghijklmnop')).toBe(false);
  });

  it('wakes only with the right token; /health needs none', async () => {
    const touches: string[] = [];
    const token = 'a-long-enough-wake-token';
    const server = createWakeServer({
      token,
      touch: async (reason) => void touches.push(reason),
      state: () => 'stopped',
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    try {
      expect((await fetch(`${base}/wake`, { method: 'POST' })).status).toBe(401);
      expect(
        (await fetch(`${base}/wake`, { method: 'POST', headers: { authorization: 'Bearer nope' } }))
          .status,
      ).toBe(401);
      expect(
        (await fetch(`${base}/wake`, { headers: { authorization: `Bearer ${token}` } })).status,
      ).toBe(404);
      expect(touches).toEqual([]);
      const ok = await fetch(`${base}/wake`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(ok.status).toBe(204);
      expect(touches).toEqual(['wake call']);
      const health = await fetch(`${base}/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true, worker: 'stopped' });
    } finally {
      server.close();
    }
  });
});
