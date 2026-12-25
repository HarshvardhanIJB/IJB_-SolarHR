import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgBoss } from 'pg-boss';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { closeItemSourceKeys } from '@solarhr/module-period-close';
import { LATE_CLOSE_ITEMS } from '@solarhr/module-statutory';
import { registerJobs } from './jobs';

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('worker start-up (database)', () => {
  let t: SeededTestDatabase;
  let boss: PgBoss;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    boss = new PgBoss({ connectionString: t.url, max: 4 });
    boss.on('error', () => undefined);
    await boss.start();
  });
  afterAll(async () => {
    await boss?.stop({ graceful: false, close: true, timeout: 2_000 });
    await t?.drop();
  });

  it('holds a period close while late-arrival deductions are open', async () => {
    expect(closeItemSourceKeys()).not.toContain(LATE_CLOSE_ITEMS);
    await registerJobs(boss, { db: t.client.db, schedules: null });
    expect(closeItemSourceKeys()).toContain(LATE_CLOSE_ITEMS);
  });
});
