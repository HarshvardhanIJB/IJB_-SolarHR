import { describe, expect, it } from 'vitest';
import { waitForDemoMarker } from './demo-wait';

describe('worker waits for the demo marker', () => {
  it('starts at once when the database is already marked, without saying anything', async () => {
    const log: string[] = [];
    await waitForDemoMarker('postgres://unused', {
      isMarked: async () => true,
      log: (l) => log.push(l),
    });
    expect(log).toEqual([]);
  });

  it('waits and says so once, then goes on as soon as the marker appears', async () => {
    const log: string[] = [];
    let checks = 0;
    await waitForDemoMarker('postgres://unused', {
      intervalMs: 10,
      limitMs: 5_000,
      isMarked: async () => ++checks >= 4,
      log: (l) => log.push(l),
    });
    expect(checks).toBe(4);
    expect(log).toEqual(['[worker] waiting for the release step to prepare the demo database']);
  });

  it('treats an unreachable database as "not yet"', async () => {
    let checks = 0;
    await waitForDemoMarker('postgres://unused', {
      intervalMs: 5,
      limitMs: 5_000,
      isMarked: async () => {
        if (++checks < 3) throw new Error('ECONNREFUSED');
        return true;
      },
      log: () => undefined,
    });
    expect(checks).toBe(3);
  });

  it('gives up after the limit with the usual error', async () => {
    await expect(
      waitForDemoMarker('postgres://unused', {
        intervalMs: 5,
        limitMs: 40,
        isMarked: async () => false,
        log: () => undefined,
      }),
    ).rejects.toThrow(/not marked as a demo database/);
  });
});
