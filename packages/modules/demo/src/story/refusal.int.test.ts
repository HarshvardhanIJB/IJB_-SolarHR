import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { count } from '@solarhr/db/orm';
import { attendancePunches, people } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { runStory } from './story';

const gate = await databaseTestGate();
const packageDir = fileURLToPath(new URL('../..', import.meta.url));

/** The story is demo only: it does nothing without DEMO_MODE and refuses a database without the marker. */
describe.skipIf(!gate.available)('demo story refusals (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
  }, 120_000);
  afterAll(() => t?.drop());

  const story = (extra: Record<string, string>) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'src/story/run.ts'], {
      cwd: packageDir,
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: t.url, NODE_ENV: 'development', ...extra },
      timeout: 120_000,
    });
  const snapshot = async () => {
    const [punches] = await t.client.db.select({ n: count() }).from(attendancePunches);
    const [persons] = await t.client.db.select({ n: count() }).from(people);
    return { punches: punches?.n, persons: persons?.n };
  };

  it('does nothing without DEMO_MODE', async () => {
    const before = await snapshot();
    const result = story({ DEMO_MODE: 'false' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('refused: DEMO_MODE is not true');
    expect(await snapshot()).toEqual(before);
  });

  it('refuses a database that is not marked as a demo database', async () => {
    const before = await snapshot();
    const result = story({ DEMO_MODE: 'true' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('not marked as a demo database');
    await expect(runStory(t.client.db, { orgSlug: 'demo', log: () => {} })).rejects.toThrow(
      /not marked/,
    );
    expect(await snapshot()).toEqual(before);
  });

  it('DEMO_STORY=false switches it off', () => {
    const result = story({ DEMO_MODE: 'true', DEMO_STORY: 'false' });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('switched off');
  });
});
