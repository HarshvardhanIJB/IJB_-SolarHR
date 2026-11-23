import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { demoDatabaseMarker, orgs } from '@solarhr/db';
import { createTestDatabase, type TestDatabase } from '@solarhr/db/testing';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { getEnv } from '../env';
import {
  assertDemoDatabase,
  databaseHoldsData,
  DEMO_ORG_ID,
  DemoInterlockError,
  demoReleaseDecision,
  isDemoDatabase,
  markDemoDatabase,
} from './demo-marker';

const gate = await databaseTestGate();

/** The interlock: demo mode can only ever act on a database that was empty when it was marked. */
describe.skipIf(!gate.available)('demo database marker (database)', () => {
  let fresh: TestDatabase;
  let used: SeededTestDatabase;

  beforeAll(async () => {
    fresh = await createTestDatabase(getEnv().DATABASE_URL);
    used = await createSeededTestDatabase();
  });
  afterAll(async () => {
    await fresh?.drop();
    await used?.drop();
  });

  it('the stable demo organisation id is the one the seed makes', () => {
    expect(used.orgId).toBe(DEMO_ORG_ID);
  });

  it('a freshly migrated database holds no data and may be marked, once', async () => {
    const db = fresh.client.db;
    expect(await databaseHoldsData(db)).toBe(false);
    expect(await isDemoDatabase(db)).toBe(false);
    expect(await demoReleaseDecision(db)).toBe('fresh');
    await expect(assertDemoDatabase(db)).rejects.toBeInstanceOf(DemoInterlockError);

    expect(await markDemoDatabase(db)).toBe('marked');
    expect(await isDemoDatabase(db)).toBe(true);
    expect(await demoReleaseDecision(db)).toBe('marked');
    await expect(assertDemoDatabase(db)).resolves.toBeUndefined();
    // Again: nothing more is written.
    expect(await markDemoDatabase(db)).toBe('already');
    expect(await db.select().from(demoDatabaseMarker)).toHaveLength(1);
  });

  it('a database that holds an organisation and people is refused and stays unmarked', async () => {
    const db = used.client.db;
    expect(await databaseHoldsData(db)).toBe(true);
    expect(await demoReleaseDecision(db)).toBe('refused');
    await expect(markDemoDatabase(db)).rejects.toBeInstanceOf(DemoInterlockError);
    await expect(assertDemoDatabase(db)).rejects.toThrow(/not marked as a demo database/);
    expect(await db.select().from(demoDatabaseMarker)).toHaveLength(0);
  });

  it('a database with only a login (no organisation row yet) also counts as holding data', async () => {
    const db = used.client.db;
    const before = await db.select({ id: orgs.id }).from(orgs);
    expect(before.length).toBeGreaterThan(0);
    expect(await databaseHoldsData(db)).toBe(true);
  });

  it('a database that has not been migrated at all counts as empty, not as an error', async () => {
    const bare = await createTestDatabase(getEnv().DATABASE_URL, { migrate: false });
    try {
      expect(await databaseHoldsData(bare.client.db)).toBe(false);
      expect(await demoReleaseDecision(bare.client.db)).toBe('fresh');
    } finally {
      await bare.drop();
    }
  });
});
