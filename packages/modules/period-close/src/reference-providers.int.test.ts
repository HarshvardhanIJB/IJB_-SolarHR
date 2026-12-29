import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dayProvidersRegistered, resetSeams } from '@solarhr/module-attendance';
import { seedLeaveForTest } from '@solarhr/module-leave/testing';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedPeriodClose } from './seed';

/*
 * The release step in this package's reference data works days out again (WP-63a). Leave and
 * holidays have to be known where it runs, a development or demo seed included.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('seeding period close (database)', () => {
  let t: SeededTestDatabase;
  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedLeaveForTest(t);
  }, 180_000);
  afterAll(() => t?.drop());

  it('registers leave and holidays itself before the step that needs them', async () => {
    resetSeams();
    await seedPeriodClose(t.client.db, t.orgId);
    expect(dayProvidersRegistered()).toBe(true);
  });
});
