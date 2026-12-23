import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { respondWith } from './invite-route';
import type { Context, SessionUser } from './trpc';

/*
 * The plain API routes signed-in staff use outside tRPC (the interview calendar invite) keep the same
 * rule as every procedure: a staff member whose organisation requires a second factor gets nothing
 * until they have enrolled it (a password-only session is refused before any record is read).
 */

const gate = await databaseTestGate();
const ID = '00000000-0000-4000-8000-000000000001';

describe.skipIf(!gate.available)('staff calendar invite route (database)', () => {
  let t: SeededTestDatabase;
  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: true }).where(eq(orgs.id, t.orgId));
  }, 300_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.2.2.2' },
  });
  const staff = (twoFactorEnabled: boolean) =>
    contextFor({
      userId: t.userId('hradmin'),
      orgId: t.orgId,
      userType: 'staff',
      twoFactorEnabled,
    });

  it('refuses a password-only staff session before reading anything', async () => {
    expect((await respondWith(staff(false), ID, 'staff')).status).toBe(403);
  });

  it('answers an enrolled staff session (here: no such interview)', async () => {
    expect((await respondWith(staff(true), ID, 'staff')).status).toBe(404);
  });

  it('refuses a signed-out caller', async () => {
    expect((await respondWith(contextFor(null), ID, 'staff')).status).toBe(401);
  });
});
