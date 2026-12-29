import { afterEach, describe, expect, it } from 'vitest';
import { getObjectStore, setObjectStore, type ObjectStore } from '@solarhr/core/storage';
import { withRealTimeDefaultStore } from './chapters/joiners';
import { atStoryTime, resetStoryTime } from './clock';

/* A file stored by a service while the story's clock is moved is still signed at the real time. */

const MONTHS_BACK = new Date('2020-01-15T11:00:00Z');

describe('the default store in a story step with the clock moved', () => {
  afterEach(() => {
    resetStoryTime();
    setObjectStore(undefined);
  });

  it('is signed at the real time inside the step, and put back after it', async () => {
    const signedIn: number[] = [];
    const store = {
      put: async () => {
        signedIn.push(new Date().getUTCFullYear());
      },
    } as unknown as ObjectStore;
    setObjectStore(store);
    const put = () => getObjectStore().put('k', new Uint8Array(), { contentType: 'text/plain' });
    await atStoryTime(MONTHS_BACK, async () => {
      await withRealTimeDefaultStore(put);
      // The story's own clock is back once the file is stored.
      expect(new Date().getUTCFullYear()).toBe(2020);
    });
    expect(signedIn).toHaveLength(1);
    expect(signedIn[0]).toBeGreaterThan(2020);
    expect(getObjectStore()).toBe(store);
  });
});
