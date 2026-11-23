import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetEnvCache } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { markDemoDatabaseForTest } from '@solarhr/module-demo/testing';
import { register } from './instrumentation';

const gate = await databaseTestGate();
const keys = ['DEMO_MODE', 'DATABASE_URL', 'NEXT_RUNTIME'] as const;

/** Web start-up: with DEMO_MODE=true the server refuses to run unless the database is a marked demo. */
describe.skipIf(!gate.available)('web start-up interlock (database)', () => {
  let t: SeededTestDatabase;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const pool = () => (globalThis as { solarhrDb?: { close(): Promise<void> } }).solarhrDb;
  const use = async (env: Record<string, string>) => {
    await pool()?.close();
    Object.assign(process.env, env);
    (globalThis as { solarhrDb?: unknown }).solarhrDb = undefined;
    resetEnvCache();
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
  }, 120_000);
  afterAll(async () => {
    // Close the pool start-up opened before the database is dropped under it.
    await (globalThis as { solarhrDb?: { close(): Promise<void> } }).solarhrDb?.close();
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    (globalThis as { solarhrDb?: unknown }).solarhrDb = undefined;
    resetEnvCache();
    await t?.drop();
  });

  it('does nothing, and opens no connection, with demo mode off', async () => {
    await use({
      DEMO_MODE: 'false',
      NEXT_RUNTIME: 'nodejs',
      DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
    });
    await expect(register()).resolves.toBeUndefined();
  });

  it('refuses to start with demo mode on and no marker; starts with it', async () => {
    await use({ DEMO_MODE: 'true', NEXT_RUNTIME: 'nodejs', DATABASE_URL: t.url });
    await expect(register()).rejects.toThrow(/not marked as a demo database/);
    await markDemoDatabaseForTest(t.client.db);
    await use({ DEMO_MODE: 'true', NEXT_RUNTIME: 'nodejs', DATABASE_URL: t.url });
    await expect(register()).resolves.toBeUndefined();
  });
});
