import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getEnv } from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { createTestDatabase, type TestDatabase } from '@solarhr/db/testing';

/*
 * The demo rule packs cover tax years to 31 March 2027. A release after that (here, with the story's
 * clock in May 2027) must not print a failed chapter: the pay chapter stops at the first month the
 * packs do not cover and says so in a plain note; the run stays a draft for a later deploy.
 */

const gate = await databaseTestGate();
const packageDir = fileURLToPath(new URL('../..', import.meta.url));

describe.skipIf(!gate.available)('demo story after the rule packs end', () => {
  let t: TestDatabase;
  let out = '';
  let status: number | null = null;

  beforeAll(async () => {
    t = await createTestDatabase(getEnv().DATABASE_URL, { migrate: false });
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/release-run.ts'], {
      cwd: packageDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        DATABASE_URL: t.url,
        DEMO_MODE: 'true',
        NODE_ENV: 'development',
        DEMO_STORY_TODAY: '2027-05-20',
        DEMO_STORY_RENDER: 'true',
      },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    out = `${result.stdout}\n${result.stderr}`;
    status = result.status;
  }, 1_200_000);
  afterAll(() => t?.drop());

  it('the pay chapter waits with a plain note, and no chapter failed', () => {
    expect(status, out.slice(-4000)).toBe(0);
    const lines = out.split('\n').filter((l) => l.startsWith('Demo story:'));
    expect(lines.filter((l) => /FAILED|not run/.test(l))).toEqual([]);
    const pay = lines.find((l) => l.startsWith('Demo story: pay:'));
    expect(pay).toMatch(/waits for rule packs that cover it/);
  });
});
