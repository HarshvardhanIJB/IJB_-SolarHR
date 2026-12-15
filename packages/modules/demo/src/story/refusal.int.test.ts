import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { count } from '@solarhr/db/orm';
import { attendancePunches, orgs, people } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import pg from 'pg';
import { markDemoDatabaseForTest } from '../testing';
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

/** On a database marked as a demo: one story at a time, the demo organisation alone, no future date. */
describe.skipIf(!gate.available)('demo story guards on a demo database (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await markDemoDatabaseForTest(t.client.db);
  }, 120_000);
  afterAll(() => t?.drop());

  const story = (extra: Record<string, string>) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'src/story/run.ts'], {
      cwd: packageDir,
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: t.url, NODE_ENV: 'development', ...extra },
      timeout: 120_000,
    });
  const punches = async () =>
    (await t.client.db.select({ n: count() }).from(attendancePunches))[0]?.n;

  it('a second story started while one holds the lock does nothing', async () => {
    const holder = new pg.Client({ connectionString: t.url });
    await holder.connect();
    try {
      await holder.query(`select pg_advisory_lock(hashtext('solarhr-demo-story'))`);
      const before = await punches();
      const result = story({ DEMO_MODE: 'true' });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('another story run is in progress');
      expect(await punches()).toBe(before);
    } finally {
      await holder.end();
    }
  });

  it('refuses a date later than today unless it may draw PDFs itself (tests, local runs)', async () => {
    const before = await punches();
    const saved = process.env['DEMO_STORY_RENDER'];
    delete process.env['DEMO_STORY_RENDER'];
    try {
      await expect(
        runStory(t.client.db, { orgSlug: 'demo', today: '2099-01-01', log: () => {} }),
      ).rejects.toThrow(/later than today/);
    } finally {
      if (saved !== undefined) process.env['DEMO_STORY_RENDER'] = saved;
    }
    expect(await punches()).toBe(before);
  });

  it('refuses when the database holds a second organisation', async () => {
    await t.client.db
      .insert(orgs)
      .values({ slug: 'second-org', name: 'Second Demo Org (invented)', timezone: 'Asia/Kolkata' });
    const before = await punches();
    await expect(runStory(t.client.db, { orgSlug: 'demo', log: () => {} })).rejects.toThrow(
      /only on the demo organisation/,
    );
    await expect(runStory(t.client.db, { orgSlug: 'second-org', log: () => {} })).rejects.toThrow(
      /only on the demo organisation/,
    );
    expect(await punches()).toBe(before);
  });
});
