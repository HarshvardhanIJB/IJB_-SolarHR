import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getEnv } from '@solarhr/core';
import { createDb } from '@solarhr/db';
import { demoDatabaseMarker } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { startRuntime } from './runtime';

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('worker start-up with demo mode (database)', () => {
  let t: SeededTestDatabase;
  const renderer = {
    fontCss: '',
    async render() {
      return Buffer.from('x');
    },
    async close() {},
  };
  const options = () => ({
    env: { ...getEnv(), DATABASE_URL: t.url, DEMO_MODE: true, QUIET_WHEN_IDLE: false },
    quiet: false,
    renderer,
  });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
  }, 120_000);
  afterAll(() => t?.drop());

  it('refuses to start with DEMO_MODE=true when the database is not marked as a demo', async () => {
    await expect(startRuntime(options())).rejects.toThrow(/not marked as a demo database/);
  });

  it('starts once the database is marked, and always starts with demo mode off', async () => {
    const off = await startRuntime({ ...options(), env: { ...options().env, DEMO_MODE: false } });
    await off.stop();
    const db = createDb(t.url, { max: 1 });
    await db.db.insert(demoDatabaseMarker).values({ orgId: t.orgId });
    await db.close();
    const on = await startRuntime(options());
    await on.stop();
  });
});
