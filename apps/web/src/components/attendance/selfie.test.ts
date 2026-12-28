import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentPosition, POSITION_WAIT_SECONDS, unrecordedKey } from './selfie';

type Success = (p: { coords: { latitude: number; longitude: number; accuracy: number } }) => void;

/** A browser whose location answer is whatever `ask` does with the two callbacks. */
const browser = (ask: (ok: Success, refused: () => void) => void) =>
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: ask } });

describe('currentPosition', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('gives up on a prompt nobody answers, after the stated time and not before', async () => {
    browser(() => undefined);
    const settled = vi.fn();
    void currentPosition().then(settled);
    await vi.advanceTimersByTimeAsync(POSITION_WAIT_SECONDS * 1000 - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith(null);
  });

  it('answers as soon as the browser does, and leaves no timer behind', async () => {
    browser((ok) => ok({ coords: { latitude: 18.5, longitude: 73.8, accuracy: 9 } }));
    await expect(currentPosition()).resolves.toEqual({ lat: 18.5, lng: 73.8, accuracyM: 9 });
    expect(vi.getTimerCount()).toBe(0);
    browser((_ok, refused) => refused());
    await expect(currentPosition()).resolves.toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('unrecordedKey', () => {
  const at = { lat: 18.5, lng: 73.8, accuracyM: 9 };

  it('says nothing where no location was to be recorded', () => {
    expect(unrecordedKey(false, null)).toBeNull();
    expect(unrecordedKey(false, at, 'unavailable')).toBeNull();
  });

  it('says that none was recorded, or that the reading was too poor to check', () => {
    expect(unrecordedKey(true, null, 'unavailable')).toBe('noPosition');
    expect(unrecordedKey(true, at, 'unavailable')).toBe('weakPosition');
    for (const status of ['inside', 'outside', 'not_checked', 'no_boundary', undefined]) {
      expect(unrecordedKey(true, at, status)).toBeNull();
    }
  });
});
