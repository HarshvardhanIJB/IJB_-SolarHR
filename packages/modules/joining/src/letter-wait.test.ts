import { describe, expect, it, vi } from 'vitest';
import { awaitOfferLetter } from './letter-wait';

const reading = (...states: string[]) => {
  const state = vi.fn(async () => (states.length > 1 ? states.shift() : states[0]));
  return { state, sweep: vi.fn(async () => undefined) };
};

describe('waiting for an offer letter', () => {
  it('waits out a letter another sweep is drawing, however many sweeps find nothing to do', async () => {
    const steps = reading(...Array<string>(20).fill('rendering'), 'ready');
    await awaitOfferLetter(steps, { pauseMs: 0 });
    expect(steps.sweep).toHaveBeenCalledTimes(21);
  });

  it('sweeps again for a letter that went back to the queue', async () => {
    const steps = reading('queued', 'rendering', 'queued', 'ready');
    await awaitOfferLetter(steps, { pauseMs: 0 });
    expect(steps.sweep).toHaveBeenCalledTimes(4);
  });

  it('stops when the letter is given up on, or was never asked for', async () => {
    await expect(awaitOfferLetter(reading('failed'), { pauseMs: 0 })).rejects.toThrow(
      'could not be made',
    );
    await expect(awaitOfferLetter(reading('none'), { pauseMs: 0 })).rejects.toThrow(
      'state is none',
    );
  });

  it('stops at its time limit on a claim nobody finishes', async () => {
    await expect(
      awaitOfferLetter(reading('rendering'), { limitMs: 0, pauseMs: 0 }),
    ).rejects.toThrow('still rendering after 0 ms');
  });
});
