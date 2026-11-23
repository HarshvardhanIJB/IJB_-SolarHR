import { describe, expect, it } from 'vitest';
import { createWorkerSignal } from './worker-signal';

function setup(options: { fail?: () => boolean } = {}) {
  let now = 1_000_000;
  const calls: { url: string; auth: string | null }[] = [];
  const log: string[] = [];
  const signal = createWorkerSignal({
    url: 'http://worker.internal:8080/',
    token: 'secret-token-123456',
    now: () => now,
    log: (line) => log.push(line),
    fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: new Headers(init.headers).get('authorization') });
      if (options.fail?.()) return new Response(null, { status: 502 });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch,
  });
  return {
    signal,
    calls,
    log,
    advance: (ms: number) => void (now += ms),
  };
}

describe('worker signal (quiet when idle)', () => {
  it('calls the wake endpoint with the bearer token and no body', async () => {
    const { signal, calls } = setup();
    signal.signal('activity');
    await signal.settled();
    expect(calls).toEqual([
      { url: 'http://worker.internal:8080/wake', auth: 'Bearer secret-token-123456' },
    ]);
  });

  it('throttles ordinary activity to one call a minute, and queued work to one every 5 seconds', async () => {
    const { signal, calls, advance } = setup();
    signal.signal('activity');
    await signal.settled();
    advance(10_000);
    signal.signal('activity');
    await signal.settled();
    expect(calls).toHaveLength(1);
    signal.signal('queued'); // 10 s since the last call: past the 5 s gap
    await signal.settled();
    expect(calls).toHaveLength(2);
    advance(3_000);
    signal.signal('queued');
    await signal.settled();
    expect(calls).toHaveLength(2);
    advance(61_000);
    signal.signal('activity');
    await signal.settled();
    expect(calls).toHaveLength(3);
  });

  it('retries a failed call on the next activity after a short pause, and says so once it works', async () => {
    let failing = true;
    const { signal, calls, log, advance } = setup({ fail: () => failing });
    signal.signal('activity');
    await signal.settled();
    expect(log.some((line) => line.includes('could not reach'))).toBe(true);
    advance(2_000);
    signal.signal('activity'); // too soon after a failure
    await signal.settled();
    expect(calls).toHaveLength(1);
    failing = false;
    advance(10_000);
    signal.signal('activity');
    await signal.settled();
    expect(calls).toHaveLength(2);
    expect(log.some((line) => line.includes('told the worker someone is here'))).toBe(true);
  });

  it('never sends anything by itself: no timers, only a call per signal', async () => {
    const { signal, calls, advance } = setup();
    advance(3_600_000);
    await signal.settled();
    expect(calls).toHaveLength(0);
  });
});
