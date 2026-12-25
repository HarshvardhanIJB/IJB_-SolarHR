import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

/*
 * The pinned date of the browser tests (e2e/pin-date/preload.mjs) moves a process's clock. A production
 * server must keep the real one unless it is the built app of the demo sweep: the test switch, demo mode
 * and an address on the machine itself, all three. Each case starts Node with the real file.
 */

const preload = new URL('../e2e/pin-date/preload.mjs', import.meta.url).href;
const PINNED_YEAR = 2099;

function yearSeen(settings: Record<string, string>): number {
  const out = execFileSync(
    process.execPath,
    ['--import', preload, '-e', 'process.stdout.write(String(new Date().getFullYear()))'],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      // Only what is listed. The case decides whether NODE_ENV is set at all; Next's types insist that
      // it always is, hence the conversion.
      env: {
        PATH: process.env['PATH'] ?? '',
        E2E_PIN_NOW_MS: String(Date.UTC(PINNED_YEAR, 5, 15)),
        E2E_PIN_REAL_MS: String(Date.now()),
        // The browser half of the file is for Playwright workers.
        E2E_PIN_BROWSER: 'off',
        ...settings,
      } as unknown as NodeJS.ProcessEnv,
    },
  );
  return Number(out);
}

const thisYear = new Date().getFullYear();
const sweep = {
  NODE_ENV: 'production',
  E2E_BUILT_APP: 'true',
  DEMO_MODE: 'true',
  APP_URL: 'http://localhost:3101',
};
const without = (name: keyof typeof sweep): Record<string, string> =>
  Object.fromEntries(Object.entries(sweep).filter(([key]) => key !== name));

describe('the pinned date of the browser tests', () => {
  it('moves the clock outside production, as the dev servers of the browser tests need', () => {
    expect(yearSeen({})).toBe(PINNED_YEAR);
    expect(yearSeen({ NODE_ENV: 'development' })).toBe(PINNED_YEAR);
  });

  it('leaves a production server on the real clock', () => {
    expect(yearSeen({ NODE_ENV: 'production' })).toBe(thisYear);
  });

  it('moves the clock of the demo sweep’s built app', () => {
    expect(yearSeen(sweep)).toBe(PINNED_YEAR);
    expect(yearSeen({ ...sweep, APP_URL: 'http://127.0.0.1:3101' })).toBe(PINNED_YEAR);
  });

  it('leaves production on the real clock when the test switch is missing or not "true"', () => {
    expect(yearSeen(without('E2E_BUILT_APP'))).toBe(thisYear);
    expect(yearSeen({ ...sweep, E2E_BUILT_APP: '1' })).toBe(thisYear);
  });

  it('leaves production on the real clock when demo mode is off', () => {
    expect(yearSeen(without('DEMO_MODE'))).toBe(thisYear);
    expect(yearSeen({ ...sweep, DEMO_MODE: 'false' })).toBe(thisYear);
  });

  it('leaves production on the real clock when the site has an address people can reach', () => {
    expect(yearSeen(without('APP_URL'))).toBe(thisYear);
    expect(yearSeen({ ...sweep, APP_URL: 'https://hr.example.com' })).toBe(thisYear);
    expect(yearSeen({ ...sweep, APP_URL: 'https://localhost.example.com' })).toBe(thisYear);
    expect(yearSeen({ ...sweep, APP_URL: 'not an address' })).toBe(thisYear);
  });
});
