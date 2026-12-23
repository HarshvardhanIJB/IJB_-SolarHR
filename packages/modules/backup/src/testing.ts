import { randomBytes } from 'node:crypto';
import { ringOf } from './seal';
import { getEnv } from '@solarhr/core';
import { createMemoryObjectStore } from '@solarhr/core/storage';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedBackup } from './seed';
import type { BackupContext } from './context';
import { locateTools, runTool } from './pg-tools';

/** True when pg_dump and pg_restore run here (CI installs the PostgreSQL 17 client; a laptop may not have it). */
export async function pgToolsAvailable(): Promise<boolean> {
  const tools = locateTools(getEnv().PG_BIN_DIR);
  try {
    const dump = await runTool(tools.dump, ['--version']);
    const restore = await runTool(tools.restore, ['--version']);
    return dump.code === 0 && restore.code === 0;
  } catch {
    return false;
  }
}

/** A backup context over a seeded test database with memory buckets and a fresh key. */
export async function backupContextFor(
  t: Pick<SeededTestDatabase, 'client' | 'orgId' | 'url'>,
  overrides: Partial<BackupContext> = {},
): Promise<
  BackupContext & {
    primaryStore: ReturnType<typeof createMemoryObjectStore>;
    secondStore: ReturnType<typeof createMemoryObjectStore>;
  }
> {
  await seedBackup(t.client.db, t.orgId);
  const primaryStore = createMemoryObjectStore();
  const secondStore = createMemoryObjectStore();
  return {
    db: t.client.db,
    orgId: t.orgId,
    timezone: 'Asia/Kolkata',
    databaseUrl: t.url,
    now: () => new Date(),
    primary: primaryStore,
    second: secondStore,
    secondId: 'test-second',
    keys: ringOf(randomBytes(32)),
    tools: locateTools(getEnv().PG_BIN_DIR),
    ...overrides,
    primaryStore,
    secondStore,
  };
}
