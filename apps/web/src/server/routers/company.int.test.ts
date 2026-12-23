import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { eq } from '@solarhr/db/orm';
import { legalEntities, orgs } from '@solarhr/db';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

/** Every procedure of Settings › Company and the document-type screen, for people with and without the permission. */
describe.skipIf(!gate.available)(
  'company set-up procedures (database)',
  { timeout: 60_000 },
  () => {
    let t: SeededTestDatabase;

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      await t.client.db.update(orgs).set({ requireStaffMfa: false });
    }, 120_000);
    afterAll(() => t?.drop());

    const contextFor = (session: SessionUser): Context => ({
      pingDb: () => t.client.ping(),
      getDb: () => t.client.db,
      getSessionUser: async () => session,
      request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
    });
    const as = (key: string) =>
      createCaller(
        contextFor({
          userId: t.userId(key),
          orgId: t.orgId,
          userType: 'staff',
          twoFactorEnabled: false,
        }),
      );
    const code = async (promise: Promise<unknown>) => {
      try {
        await promise;
        return 'OK';
      } catch (error) {
        return error instanceof TRPCError ? error.code : String(error);
      }
    };

    const entityId = () => t.id('entity:DHE');
    const locationId = () => t.id('location:PUN-HO');
    const newLocation = {
      kind: 'create' as const,
      code: 'TST-1',
      name: 'Test place',
      placeKind: 'branch' as const,
      legalEntityId: '' as string,
      city: 'Pune',
      stateCode: 'MH',
    };

    it('entity procedures: only those with core.entity.manage; the reveal needs its own permission', async () => {
      const calls = {
        get: (c: ReturnType<typeof as>) => c.company.entities.get({ id: entityId() }),
        changes: (c: ReturnType<typeof as>) => c.company.entities.changes(),
        propose: (c: ReturnType<typeof as>) =>
          c.company.entities.propose({ kind: 'delete', entityId: entityId() }),
      };
      // hr_admin and admin hold core.entity.manage; the propose is refused for use, but not for access.
      for (const key of ['employee', 'hrexec', 'payroll', 'interviewer', 'manager', 'director']) {
        for (const [name, call] of Object.entries(calls)) {
          expect(await code(call(as(key))), `${key} ${name}`).toBe('FORBIDDEN');
        }
      }
      expect(await code(calls.get(as('hradmin')))).toBe('OK');
      expect(await code(calls.changes(as('hradmin')))).toBe('OK');
      expect(await code(calls.changes(as('admin')))).toBe('OK');
      // An entity in use is refused (CONFLICT), after access was granted.
      expect(await code(calls.propose(as('hradmin')))).toBe('CONFLICT');

      const reveal = (c: ReturnType<typeof as>) =>
        c.company.entities.revealPan({ id: entityId(), reason: 'checking the PAN on a form' });
      for (const key of ['employee', 'manager', 'interviewer', 'director'])
        expect(await code(reveal(as(key))), key).toBe('FORBIDDEN');
      for (const key of ['hradmin', 'hrexec', 'payroll'])
        expect(await code(reveal(as(key))), key).toBe('OK');
    });

    it('location procedures: only those with core.location.manage', async () => {
      const calls = {
        get: (c: ReturnType<typeof as>) => c.company.locations.get({ id: locationId() }),
        changes: (c: ReturnType<typeof as>) => c.company.locations.changes(),
        propose: (c: ReturnType<typeof as>) =>
          c.company.locations.propose({ ...newLocation, legalEntityId: entityId() }),
      };
      for (const key of ['employee', 'hrexec', 'payroll', 'interviewer', 'manager', 'director']) {
        for (const [name, call] of Object.entries(calls)) {
          expect(await code(call(as(key))), `${key} ${name}`).toBe('FORBIDDEN');
        }
      }
      expect(await code(calls.get(as('hradmin')))).toBe('OK');
      expect(await code(calls.changes(as('hradmin')))).toBe('OK');
      expect(await code(calls.propose(as('hradmin')))).toBe('OK');
    });

    it('an entity is proposed by one person and approved by another through the approvals inbox', async () => {
      const proposed = await as('hradmin').company.entities.propose({
        kind: 'create',
        code: 'WEB',
        legalName: 'Invented Web Test Private Limited',
        pan: 'YYYYY8888Y',
        addressLine1: '2 Test Road',
        city: 'Pune',
        stateCode: 'MH',
        pincode: '411001',
      });
      const [none] = await t.client.db
        .select()
        .from(legalEntities)
        .where(eq(legalEntities.code, 'WEB'));
      expect(none).toBeUndefined();
      expect(
        await code(as('hradmin').approvals.request.approve({ id: proposed.approvalRequestId })),
      ).not.toBe('OK');
      await as('admin').approvals.request.approve({ id: proposed.approvalRequestId });
      const list = await as('hradmin').org.entities.list();
      const created = list.find((e) => e.code === 'WEB')!;
      expect(created.panMasked).toBe('XXXXXX888Y');
      expect(JSON.stringify(list)).not.toContain('YYYYY8888Y');
      const overview = await as('hradmin').company.entities.get({ id: created.id });
      expect(overview.dependents).toEqual([]);
    });

    it('document types: removing one needs the permission; reading the permission list too', async () => {
      expect(await code(as('employee').documents.types.readPermissions())).toBe('FORBIDDEN');
      expect(await code(as('hradmin').documents.types.readPermissions())).toBe('OK');
      expect(await code(as('employee').documents.types.remove({ key: 'nothing_here' }))).toBe(
        'FORBIDDEN',
      );
      expect(await code(as('hradmin').documents.types.remove({ key: 'nothing_here' }))).toBe(
        'NOT_FOUND',
      );
      // A seeded type with documents (or templates) under it is in use.
      await as('hradmin').documents.types.upsert({
        key: 'router_test_type',
        name: 'Router test type',
        allowedMediaTypes: ['application/pdf'],
        maxSizeBytes: 1024,
      });
      expect(await code(as('hradmin').documents.types.remove({ key: 'router_test_type' }))).toBe(
        'OK',
      );
    });
  },
);
