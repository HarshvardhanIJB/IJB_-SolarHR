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
      // The proposer cannot approve their own proposal: refused as forbidden.
      expect(
        await code(as('hradmin').approvals.request.approve({ id: proposed.approvalRequestId })),
      ).toBe('FORBIDDEN');
      await as('admin').approvals.request.approve({ id: proposed.approvalRequestId });
      const list = await as('hradmin').org.entities.list();
      const created = list.find((e) => e.code === 'WEB')!;
      expect(created.panMasked).toBe('XXXXXX888Y');
      expect(JSON.stringify(list)).not.toContain('YYYYY8888Y');
      const overview = await as('hradmin').company.entities.get({ id: created.id });
      expect(overview.dependents).toEqual([]);
    });

    it('document types: every change is proposed by a person with the permission and approved by a second', async () => {
      expect(await code(as('employee').documents.types.readPermissions())).toBe('FORBIDDEN');
      expect(await code(as('hradmin').documents.types.readPermissions())).toBe('OK');
      const create = {
        kind: 'create' as const,
        key: 'router_test_type',
        name: 'Router test type',
        allowedMediaTypes: ['application/pdf'],
        maxSizeBytes: 1024,
      };
      for (const key of ['employee', 'hrexec', 'interviewer', 'manager']) {
        expect(await code(as(key).company.documentTypes.propose(create)), key).toBe('FORBIDDEN');
        expect(await code(as(key).company.documentTypes.changes()), key).toBe('FORBIDDEN');
      }
      expect(await code(as('hradmin').company.documentTypes.changes())).toBe('OK');
      const proposed = await as('hradmin').company.documentTypes.propose(create);
      expect((await as('hradmin').documents.types.list()).map((x) => x.key)).not.toContain(
        'router_test_type',
      );
      await as('admin').approvals.request.approve({ id: proposed.approvalRequestId });
      expect((await as('hradmin').documents.types.list()).map((x) => x.key)).toContain(
        'router_test_type',
      );
      // A type the product files under is never removed.
      expect(
        await code(
          as('hradmin').company.documentTypes.propose({ kind: 'delete', key: 'identity_proof' }),
        ),
      ).toBe('CONFLICT');
      const removal = await as('hradmin').company.documentTypes.propose({
        kind: 'delete',
        key: 'router_test_type',
      });
      await as('admin').approvals.request.approve({ id: removal.approvalRequestId });
      expect((await as('hradmin').documents.types.list()).map((x) => x.key)).not.toContain(
        'router_test_type',
      );
    });

    it('limits: those who may change routes list and propose; a limit out of range or unknown is refused', async () => {
      for (const key of ['employee', 'hrexec', 'payroll', 'manager']) {
        expect(await code(as(key).company.limits.list()), key).toBe('FORBIDDEN');
        expect(await code(as(key).company.limits.changes()), key).toBe('FORBIDDEN');
        expect(
          await code(as(key).company.limits.propose({ slot: 'leave_hr_days', value: 7 })),
          key,
        ).toBe('FORBIDDEN');
      }
      expect(await code(as('hradmin').company.limits.list())).toBe('OK');
      expect(await code(as('admin').company.limits.changes())).toBe('OK');
      expect(
        await code(as('hradmin').company.limits.propose({ slot: 'leave_hr_days', value: 9999 })),
      ).toBe('BAD_REQUEST');
      expect(
        await code(as('hradmin').company.limits.propose({ slot: 'no_such_limit', value: 3 })),
      ).toBe('BAD_REQUEST');
      const proposed = await as('hradmin').company.limits.propose({
        slot: 'leave_hr_days',
        value: 7,
      });
      const waiting = (await as('admin').company.limits.changes()).find(
        (c) => c.id === proposed.request.id,
      );
      expect(waiting?.preview).toEqual([{ field: 'limit', before: '5', after: '7' }]);
      // The approver arriving from the inbox finds the change by its id, whatever its kind.
      expect((await as('admin').company.changes.get({ id: proposed.request.id })).subject).toBe(
        'workflow_limit',
      );
      expect(await code(as('employee').company.changes.get({ id: proposed.request.id }))).toBe(
        'FORBIDDEN',
      );
      await as('admin').approvals.request.approve({ id: proposed.approvalRequestId });
      expect(
        (await as('hradmin').company.limits.list()).find((l) => l.slot === 'leave_hr_days')?.value,
      ).toBe(7);
      // A limit is taken away the same way.
      const unset = await as('hradmin').company.limits.propose({
        slot: 'leave_hr_days',
        value: null,
      });
      await as('admin').approvals.request.approve({ id: unset.approvalRequestId });
      expect(
        (await as('hradmin').company.limits.list()).find((l) => l.slot === 'leave_hr_days')?.value,
      ).toBeNull();
    });

    it('overtime rules: set up only by those who may, never under twice, approved by another', async () => {
      // Nothing statutory binds until the company says so.
      const rules = {
        statutoryFloor: false,
        statutoryHours: false,
        ceilingBinds: false,
        dailyHoursBind: false,
        weeklyHoursBind: false,
        restDayBinds: false,
        weeklyOffMoney: 'larger',
        holidayRestDay: false,
        rateMultipleHundredths: 200,
        registerRequired: false,
      } as const;
      for (const key of ['employee', 'hrexec']) {
        expect(await code(as(key).company.overtimeRules.get()), key).toBe('FORBIDDEN');
        expect(await code(as(key).company.overtimeRules.propose(rules)), key).toBe('FORBIDDEN');
      }
      expect((await as('hradmin').company.overtimeRules.get()).current).toEqual(rules);
      expect(
        await code(
          as('hradmin').company.overtimeRules.propose({ ...rules, rateMultipleHundredths: 150 }),
        ),
      ).toBe('BAD_REQUEST');
      const proposed = await as('hradmin').company.overtimeRules.propose({
        ...rules,
        registerRequired: true,
      });
      expect((await as('hradmin').company.overtimeRules.get()).current.registerRequired).toBe(
        false,
      );
      await as('admin').approvals.request.approve({ id: proposed.approvalRequestId });
      expect((await as('hradmin').company.overtimeRules.get()).current.registerRequired).toBe(true);
    });

    it('approvers: only people who may propose are told who could approve', async () => {
      expect(await code(as('employee').company.approvers())).toBe('FORBIDDEN');
      expect(await code(as('hrexec').company.approvers())).toBe('FORBIDDEN');
      expect((await as('admin').company.approvers()).otherApprovers).toBeGreaterThan(0);
      expect((await as('hradmin').company.approvers()).otherApprovers).toBeGreaterThan(0);
    });

    it('close checks: what is in the way is told before a close is proposed', async () => {
      const dhe = t.id('entity:DHE');
      expect(
        await code(as('employee').company.entities.closeCheck({ id: dhe, closedOn: '2030-01-01' })),
      ).toBe('FORBIDDEN');
      const check = await as('hradmin').company.entities.closeCheck({
        id: dhe,
        closedOn: '2030-01-01',
      });
      expect(check.blocking.map((b) => b.kind)).toEqual(
        expect.arrayContaining(['locations', 'seats', 'employments']),
      );
      expect(
        await code(as('hradmin').company.entities.closeCheck({ id: dhe, closedOn: '2026-02-31' })),
      ).toBe('BAD_REQUEST');
      const place = await as('hradmin').company.locations.closeCheck({
        id: t.id('location:PUN-HO'),
        closedOn: '2030-01-01',
      });
      expect(place.blocking.map((b) => b.kind)).toEqual(expect.arrayContaining(['seats']));
      expect(
        await code(
          as('employee').company.locations.closeCheck({
            id: t.id('location:PUN-HO'),
            closedOn: '2030-01-01',
          }),
        ),
      ).toBe('FORBIDDEN');
    });
  },
);
