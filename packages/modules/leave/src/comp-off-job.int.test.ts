import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from '@solarhr/db/orm';
import { attendanceHolidayClaims, leaveLedgerEntries } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import type * as CompOff from './compoff';
import { registerLeaveSeams } from './index';
import { runCompOffJob } from './jobs';
import { seedLeaveForTest } from './testing';
import { ist, pin } from './test-support';

/* The nightly comp off job when HR's reminder fails: the day's credits are still made. */

vi.mock('./compoff', async (importOriginal) => ({
  ...(await importOriginal<typeof CompOff>()),
  remindOverdueCompOff: vi.fn(() => Promise.reject(new Error('mail is down'))),
}));

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('comp off job (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedLeaveForTest(t);
    registerLeaveSeams();
    pin(() => ist('2026-11-13', '10:00'));
  }, 240_000);
  afterAll(() => {
    pin(null);
    return t?.drop();
  });

  it('keeps the credits when the reminder fails, and logs which organisation', async () => {
    const [claim] = await t.client.db
      .insert(attendanceHolidayClaims)
      .values({
        orgId: t.orgId,
        personId: t.id('person:POS-0005'),
        workDate: '2026-11-08',
        dayKind: 'weekly_off',
        workedMinutes: 480,
        outcome: 'comp_off',
        status: 'approved',
        decidedAt: ist('2026-11-09', '10:00'),
      })
      .returning({ id: attendanceHolidayClaims.id });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = await runCompOffJob(t.client.db, { now: ist('2026-11-13', '10:00') });
    expect(result).toMatchObject({ credited: 1, errors: 1 });
    expect(
      await t.client.db
        .select()
        .from(leaveLedgerEntries)
        .where(eq(leaveLedgerEntries.sourceId, claim!.id)),
    ).toHaveLength(1);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining(`org=${t.orgId}`));
    logged.mockRestore();
  });
});
