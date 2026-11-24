import { describe, expect, it } from 'vitest';
import { isConnectionError, retryConnect } from './connection-retry';

const withCode = (code: string, message = 'x') => Object.assign(new Error(message), { code });

describe('isConnectionError', () => {
  it.each(['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', '57P03'])(
    'is true for %s',
    (code) => {
      expect(isConnectionError(withCode(code))).toBe(true);
    },
  );

  it('is true for "starting up", a connect timeout, and a cause or aggregate holding one', () => {
    expect(isConnectionError(new Error('the database system is starting up'))).toBe(true);
    expect(isConnectionError(new Error('timeout exceeded when trying to connect'))).toBe(true);
    const wrapped = new Error('Failed query: select 1', { cause: withCode('ECONNREFUSED') });
    expect(isConnectionError(wrapped)).toBe(true);
    const both = new AggregateError([withCode('ETIMEDOUT'), withCode('ECONNREFUSED')], 'x');
    expect(isConnectionError(both)).toBe(true);
  });

  it('is false for anything that reached the database or is not about connecting', () => {
    expect(isConnectionError(withCode('28P01'))).toBe(false); // wrong password
    expect(isConnectionError(withCode('3D000'))).toBe(false); // no such database
    expect(isConnectionError(withCode('42601'))).toBe(false); // syntax error
    expect(isConnectionError(new Error('anything else'))).toBe(false);
    expect(isConnectionError(new AggregateError([withCode('ECONNREFUSED'), new Error('x')]))).toBe(
      false,
    );
    expect(isConnectionError(undefined)).toBe(false);
  });
});

describe('retryConnect', () => {
  const clock = () => {
    let t = 0;
    return {
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
      waited: () => t,
    };
  };

  it('tries again after a refused connect, one plain line per try, then succeeds', async () => {
    const c = clock();
    const log: string[] = [];
    let calls = 0;
    const result = await retryConnect(
      async () => {
        if (++calls <= 2) throw withCode('ECONNREFUSED');
        return 'connected';
      },
      { totalMs: 90_000, log: (l) => log.push(l), now: c.now, sleep: c.sleep },
    );
    expect(result).toBe('connected');
    expect(calls).toBe(3);
    expect(log).toEqual(Array(2).fill('database not answering yet, trying again'));
  });

  it('backs off (0.5 s, 1 s, 2 s, 4 s, then 5 s at most) and stops when the time is used up', async () => {
    const c = clock();
    const sleeps: number[] = [];
    let calls = 0;
    await expect(
      retryConnect(
        async () => {
          calls++;
          throw withCode('ECONNREFUSED');
        },
        {
          totalMs: 20_000,
          now: c.now,
          sleep: async (ms) => {
            sleeps.push(ms);
            await c.sleep(ms);
          },
        },
      ),
    ).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    expect(sleeps.slice(0, 6)).toEqual([500, 1000, 2000, 4000, 5000, 5000]);
    expect(c.waited()).toBe(20_000);
    expect(calls).toBeGreaterThan(4);
  });

  it('fails at once on an error that is not a connection error (no retry, no log)', async () => {
    let calls = 0;
    const log: string[] = [];
    await expect(
      retryConnect(
        async () => {
          calls++;
          throw withCode('28P01');
        },
        { totalMs: 90_000, log: (l) => log.push(l), sleep: async () => undefined },
      ),
    ).rejects.toMatchObject({ code: '28P01' });
    expect(calls).toBe(1);
    expect(log).toEqual([]);
  });
});
