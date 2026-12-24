import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  approvalRequestSteps,
  approvalWorkflows,
  auditLog,
  companyChangeRequests,
  legalEntities,
  legalEntityBankAccounts,
  legalEntityRegistrations,
  locations,
  type Database,
} from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { createTestObjectStore, type TestObjectStore } from '../storage/testing';
import { withScope } from '../access/scope';
import { approveRequest } from '../approvals/engine';
import { defineApprovalEntity } from '../approvals/registry';
import { submitForApproval } from '../approvals/engine';
import { insertWorkflowVersion } from '../approvals/workflows';
import { withoutDemoValues } from '../reference/items';
import { AccessDeniedError } from '../errors';
import {
  removeDocumentType,
  storeDocument,
  upsertDocumentType,
  type DocumentDeps,
} from '../documents/index';
import { samplePdf } from '../documents/test-files';
import { entityDependents, locationDependents } from './closed';
import {
  companyApprovers,
  getEntityOverview,
  listCompanyChanges,
  listEntities,
  listLocations,
  proposeEntityChange,
  proposeLimit,
  proposeLocationChange,
} from './service';
import { listLimits } from './limits';

const gate = await databaseTestGate();

// Invented values only: a PAN-shaped string and an account number that belong to no one.
const NEW_PAN = 'ZZZZZ9999Z';
const NEW_ACCOUNT = '99887766554433';

/** Audit rows carry bigint sequence numbers. */
const stringify = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe.skipIf(!gate.available)('company set-up (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;
  let storage: TestObjectStore;
  let deps: DocumentDeps;

  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db, await t.actor(key), work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
    storage = await createTestObjectStore();
    deps = { store: storage.store };
  });
  afterAll(async () => {
    await storage?.cleanup();
    await t?.drop();
  });

  const newEntity = (code: string) => ({
    kind: 'create' as const,
    code,
    legalName: `Invented Solar ${code} Private Limited`,
    pan: NEW_PAN,
    addressLine1: '1 Test Road',
    city: 'Nagpur',
    stateCode: 'MH',
    pincode: '440001',
    registrations: [
      { kind: 'tan' as const, registrationNumber: 'NAGT00001A' },
      { kind: 'pt' as const, stateCode: 'MH', registrationNumber: '27000000001P' },
    ],
    salaryBank: {
      bankName: 'Invented Bank',
      ifsc: 'INVD0000001',
      accountName: 'Invented Solar Salary',
      accountNumber: NEW_ACCOUNT,
    },
  });

  it('a second legal entity is proposed by one user and approved by another; identifiers are sealed', async () => {
    const proposed = await as('hradmin', (s) => proposeEntityChange(s, newEntity('NGP')));
    // Nothing exists until a second person approves.
    expect(await db.select().from(legalEntities).where(eq(legalEntities.code, 'NGP'))).toHaveLength(
      0,
    );

    // The proposer cannot approve their own change.
    expect(
      await errorOf(as('hradmin', (s) => approveRequest(s, proposed.approvalRequestId, {}))),
    ).toMatchObject({ code: 'errors.approvals.makerChecker' });
    expect(await db.select().from(legalEntities).where(eq(legalEntities.code, 'NGP'))).toHaveLength(
      0,
    );

    await as('admin', (s) => approveRequest(s, proposed.approvalRequestId, { comment: 'ok' }));
    // The sealed values are blanked once the request is decided; its name, kind and date stay.
    const [decided] = await db
      .select()
      .from(companyChangeRequests)
      .where(eq(companyChangeRequests.id, proposed.request.id));
    expect(decided).toMatchObject({ status: 'approved', payload: {}, label: expect.any(String) });
    const [entity] = await db.select().from(legalEntities).where(eq(legalEntities.code, 'NGP'));
    expect(entity).toBeDefined();
    // Sealed in the database: no clear PAN anywhere in the row; last four kept for the mask.
    expect(JSON.stringify(entity)).not.toContain(NEW_PAN);
    expect(entity!.panEnc).toBeTruthy();
    expect(entity!.panBidx).toBeTruthy();
    expect(entity!.panLast4).toBe(NEW_PAN.slice(-4));

    const [bank] = await db
      .select()
      .from(legalEntityBankAccounts)
      .where(eq(legalEntityBankAccounts.legalEntityId, entity!.id));
    expect(bank!.purpose).toBe('salary');
    expect(JSON.stringify(bank)).not.toContain(NEW_ACCOUNT);
    expect(bank!.accountNumberLast4).toBe(NEW_ACCOUNT.slice(-4));
    const registrations = await db
      .select()
      .from(legalEntityRegistrations)
      .where(eq(legalEntityRegistrations.legalEntityId, entity!.id));
    expect(registrations.map((r) => r.kind).sort()).toEqual(['pt', 'tan']);

    // Masked on screen; the full value only through the reveal, which is audited.
    const views = await as('hradmin', (s) => listEntities(s));
    const view = views.find((e) => e.code === 'NGP')!;
    expect(view.panMasked).toBe(`XXXXXX${NEW_PAN.slice(-4)}`);
    expect(JSON.stringify(view)).not.toContain(NEW_PAN);
    const overview = await as('hradmin', (s) => getEntityOverview(s, entity!.id));
    expect(JSON.stringify(overview)).not.toContain(NEW_ACCOUNT);
    expect(overview.bankAccounts[0]!.accountNumberMasked).toBe(`XXXXXX${NEW_ACCOUNT.slice(-4)}`);
    // A new entity starts with nothing depending on it and the organisation's number formats.
    expect(overview.dependents).toEqual([]);
    expect(overview.numberFormats.orgWide).toBeGreaterThan(0);

    // The proposal and its approval are in the audit log, without any identifier.
    const trail = await db.select().from(auditLog).where(eq(auditLog.orgId, t.orgId));
    const company = trail.filter((row) => row.action.startsWith('company.'));
    expect(company.map((row) => row.action)).toEqual(
      expect.arrayContaining(['company.change.propose', 'company.entity.create']),
    );
    expect(stringify(company)).not.toContain(NEW_PAN);
    expect(stringify(company)).not.toContain(NEW_ACCOUNT);
  });

  it('a location is created by approval, with its state, and shows where one is chosen', async () => {
    const [entity] = await db.select().from(legalEntities).where(eq(legalEntities.code, 'NGP'));
    const proposed = await as('hradmin', (s) =>
      proposeLocationChange(s, {
        kind: 'create',
        code: 'NGP-HO',
        name: 'Nagpur office',
        placeKind: 'head_office',
        legalEntityId: entity!.id,
        city: 'Nagpur',
        stateCode: 'MH',
      }),
    );
    expect(await db.select().from(locations).where(eq(locations.code, 'NGP-HO'))).toHaveLength(0);
    await as('admin', (s) => approveRequest(s, proposed.approvalRequestId, {}));
    const list = await as('hradmin', (s) => listLocations(s));
    const place = list.find((l) => l.code === 'NGP-HO');
    expect(place).toMatchObject({ stateCode: 'MH', legalEntityId: entity!.id, active: true });
    // The entity cannot take a code twice, nor can two proposals wait with the same one.
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeLocationChange(s, {
            kind: 'create',
            code: 'NGP-HO',
            name: 'Again',
            placeKind: 'branch',
            legalEntityId: entity!.id,
            city: 'Nagpur',
            stateCode: 'MH',
          }),
        ),
      ),
    ).toMatchObject({ code: 'errors.company.codeTaken' });
  });

  it('an entity or location in use cannot be removed; one nothing uses can, and a closed one is not deleted', async () => {
    const seededEntity = t.id('entity:DHE');
    const seededLocation = t.id('location:PUN-HO');
    expect((await entityDependents(db, t.orgId, seededEntity)).length).toBeGreaterThan(0);
    expect((await locationDependents(db, t.orgId, seededLocation)).length).toBeGreaterThan(0);
    expect(
      await errorOf(
        as('hradmin', (s) => proposeEntityChange(s, { kind: 'delete', entityId: seededEntity })),
      ),
    ).toMatchObject({ code: 'errors.company.inUse' });
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeLocationChange(s, { kind: 'delete', locationId: seededLocation }),
        ),
      ),
    ).toMatchObject({ code: 'errors.company.inUse' });

    // A mistaken entry nothing uses can be removed (with a second person's approval).
    const [ngpHo] = await db.select().from(locations).where(eq(locations.code, 'NGP-HO'));
    const removeLocation = await as('hradmin', (s) =>
      proposeLocationChange(s, { kind: 'delete', locationId: ngpHo!.id }),
    );
    await as('admin', (s) => approveRequest(s, removeLocation.approvalRequestId, {}));
    expect(await db.select().from(locations).where(eq(locations.code, 'NGP-HO'))).toHaveLength(0);

    // An entity that is used is closed with an end date; it keeps every record.
    const today = (await as('hradmin', (s) => getEntityOverview(s, seededEntity))).today;
    // It still has open locations, so it cannot be closed yet.
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeEntityChange(s, { kind: 'close', entityId: seededEntity, closedOn: today }),
        ),
      ),
    ).toMatchObject({ code: expect.stringMatching(/^errors\.company\.closeBlocked:.*locations=/) });
    // The end date cannot be in the future.
    const [ngp] = await db.select().from(legalEntities).where(eq(legalEntities.code, 'NGP'));
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeEntityChange(s, { kind: 'close', entityId: ngp!.id, closedOn: '2999-01-01' }),
        ),
      ),
    ).toMatchObject({ code: 'errors.company.closeInFuture' });
    const close = await as('hradmin', (s) =>
      proposeEntityChange(s, { kind: 'close', entityId: ngp!.id, closedOn: today }),
    );
    await as('admin', (s) => approveRequest(s, close.approvalRequestId, {}));
    const [closed] = await db.select().from(legalEntities).where(eq(legalEntities.id, ngp!.id));
    expect(closed).toMatchObject({ active: false, closedOn: today });
    // A closed entity takes no new location.
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeLocationChange(s, {
            kind: 'create',
            code: 'NGP-2',
            name: 'Second',
            placeKind: 'branch',
            legalEntityId: ngp!.id,
            city: 'Nagpur',
            stateCode: 'MH',
          }),
        ),
      ),
    ).toMatchObject({ code: 'errors.company.entityClosed' });
  });

  it('an unused entity added by mistake can be removed with a second approval', async () => {
    const proposed = await as('hradmin', (s) => proposeEntityChange(s, newEntity('TMP')));
    await as('admin', (s) => approveRequest(s, proposed.approvalRequestId, {}));
    const [entity] = await db.select().from(legalEntities).where(eq(legalEntities.code, 'TMP'));
    const removal = await as('hradmin', (s) =>
      proposeEntityChange(s, { kind: 'delete', entityId: entity!.id }),
    );
    await as('admin', (s) => approveRequest(s, removal.approvalRequestId, {}));
    expect(await db.select().from(legalEntities).where(eq(legalEntities.code, 'TMP'))).toHaveLength(
      0,
    );
    expect(
      await db
        .select()
        .from(legalEntityBankAccounts)
        .where(and(eq(legalEntityBankAccounts.legalEntityId, entity!.id))),
    ).toHaveLength(0);
  });

  it('says whether anyone else could approve', async () => {
    // The demo has an administrator and an HR administrator: each has the other.
    expect((await as('admin', (s) => companyApprovers(s))).otherApprovers).toBeGreaterThan(0);
    expect((await as('hradmin', (s) => companyApprovers(s))).otherApprovers).toBeGreaterThan(0);
    expect(await errorOf(as('employee', (s) => companyApprovers(s)))).toBeInstanceOf(
      AccessDeniedError,
    );
  });

  it('only people with the permission can propose or read changes', async () => {
    for (const key of ['employee', 'hrexec', 'interviewer']) {
      expect(
        await errorOf(as(key, (s) => proposeEntityChange(s, newEntity('NOPE')))),
        key,
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await errorOf(
          as(key, (s) =>
            proposeLocationChange(s, {
              kind: 'create',
              code: 'NOPE',
              name: 'No',
              placeKind: 'branch',
              legalEntityId: t.id('entity:DHE'),
              city: 'Pune',
              stateCode: 'MH',
            }),
          ),
        ),
        key,
      ).toBeInstanceOf(AccessDeniedError);
    }
    expect(await errorOf(as('employee', (s) => listCompanyChanges(s)))).toBeInstanceOf(
      AccessDeniedError,
    );
    const changes = await as('hradmin', (s) => listCompanyChanges(s, { subject: 'entity' }));
    expect(changes.length).toBeGreaterThan(0);
    // The sealed payload is never part of what a list returns.
    expect(JSON.stringify(changes)).not.toContain('payload');
  });

  it('a document type is created, used for an upload, and then cannot be removed', async () => {
    const created = await as('hradmin', (s) =>
      upsertDocumentType(s, {
        key: 'site_permit',
        name: 'Site permit',
        allowedMediaTypes: ['application/pdf'],
        maxSizeBytes: 5 * 1024 * 1024,
        expires: true,
        reminderLeadDays: [30, 7],
        retentionDays: 3650,
        readPermission: 'documents.sensitive.read',
      }),
    );
    expect(created).toMatchObject({ key: 'site_permit', expires: true, retentionDays: 3650 });
    const permit = await samplePdf('permit');
    await as('hradmin', (s) =>
      storeDocument(
        s,
        {
          typeKey: 'site_permit',
          ownerEntityType: 'people.employee',
          ownerEntityId: randomUUID(),
          legalEntityId: t.id('entity:DHE'),
          title: 'Permit for the Pune site',
          fileName: 'permit.pdf',
          mediaType: 'application/pdf',
          bytes: permit,
          expiresOn: '2027-12-31',
        },
        deps,
      ),
    );
    expect(await errorOf(as('hradmin', (s) => removeDocumentType(s, 'site_permit')))).toMatchObject(
      { code: 'errors.documents.typeInUse' },
    );
    // One nothing was filed under can go; without the permission it cannot.
    await as('hradmin', (s) =>
      upsertDocumentType(s, {
        key: 'unused_type',
        name: 'Unused',
        allowedMediaTypes: ['application/pdf'],
        maxSizeBytes: 1024,
      }),
    );
    expect(
      await errorOf(as('employee', (s) => removeDocumentType(s, 'unused_type'))),
    ).toBeInstanceOf(AccessDeniedError);
    await as('hradmin', (s) => removeDocumentType(s, 'unused_type'));
  });

  describe('limits in approval routes', () => {
    // A stand-in for the leave module's entity: the route is what is tested, not leave.
    const LEAVE = 'leave.request';
    const demoRoute = {
      entityType: LEAVE,
      name: 'Leave approval (demo)',
      effectiveFrom: new Date('2025-01-01T00:00:00Z'),
      fallbackRoleKey: 'hr_admin',
      steps: [
        { name: 'Reporting manager', approver: { kind: 'role' as const, ref: 'hiring_manager' } },
        {
          name: 'HR approval',
          approver: { kind: 'role' as const, ref: 'hr_admin' },
          conditions: [{ fact: 'days', op: 'gt' as const, value: 5 }],
        },
      ],
    };

    const submitLeave = (days: number) =>
      as('employee', async (s) =>
        submitForApproval(s, {
          entityType: LEAVE,
          entityId: randomUUID(),
          makerId: s.actor.userId!,
          title: `Leave, ${days} days`,
          facts: { days },
        }),
      );
    const stepStatus = async (requestId: string, name: string) => {
      const rows = await db
        .select()
        .from(approvalRequestSteps)
        .where(eq(approvalRequestSteps.requestId, requestId));
      return rows.find((row) => row.name === name)?.status;
    };

    it('a route shipped without its limit applies the step to every request, and a limit changes who approves', async () => {
      defineApprovalEntity({
        entityType: LEAVE,
        subject: 'none',
        noSubjectReason: 'A stand-in for the leave request in this test.',
        onApproved: async () => {},
        onRejected: async () => {},
        onSentBack: async () => {},
        onWithdrawn: async () => {},
      });
      // What a real site is shipped: the demo route without its number.
      await insertWorkflowVersion(
        db,
        t.orgId,
        withoutDemoValues({ ...demoRoute, effectiveFrom: new Date('2025-01-01T00:00:00Z') }),
      );
      const before = await as('hradmin', (s) => listLimits(s));
      expect(before.find((l) => l.slot === 'leave_hr_days')).toMatchObject({
        value: null,
        pending: null,
      });

      const inFlight = await submitLeave(3);
      // No limit yet: even a 3-day request goes to HR approval.
      expect(await stepStatus(inFlight.id, 'HR approval')).not.toBe('skipped');

      // Only a holder of the workflow permission may propose; a second user decides.
      expect(
        await errorOf(as('employee', (s) => proposeLimit(s, { slot: 'leave_hr_days', value: 5 }))),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        await errorOf(as('hradmin', (s) => proposeLimit(s, { slot: 'no_such_slot', value: 5 }))),
      ).toMatchObject({ code: 'errors.company.limitUnknown' });
      expect(
        await errorOf(as('hradmin', (s) => proposeLimit(s, { slot: 'leave_hr_days', value: -1 }))),
      ).toMatchObject({ code: 'errors.company.limitRange' });
      const proposed = await as('hradmin', (s) =>
        proposeLimit(s, { slot: 'leave_hr_days', value: 5 }),
      );
      const waiting = await as('admin', (s) =>
        listCompanyChanges(s, { subject: 'workflow_limit' }),
      );
      expect(waiting.find((c) => c.id === proposed.request.id)?.preview).toEqual([
        { field: 'limit', before: null, after: '5' },
      ]);
      const versionsBefore = await db
        .select()
        .from(approvalWorkflows)
        .where(eq(approvalWorkflows.entityType, LEAVE));
      // Proposing changes nothing; the same limit cannot wait twice.
      expect(
        await errorOf(as('hradmin', (s) => proposeLimit(s, { slot: 'leave_hr_days', value: 6 }))),
      ).toMatchObject({ code: 'errors.company.changePending' });
      expect(
        await errorOf(as('hradmin', (s) => approveRequest(s, proposed.approvalRequestId, {}))),
      ).toMatchObject({ code: 'errors.approvals.makerChecker' });
      await as('admin', (s) => approveRequest(s, proposed.approvalRequestId, {}));

      // A new version: the old one is closed, not edited.
      const versions = await db
        .select()
        .from(approvalWorkflows)
        .where(eq(approvalWorkflows.entityType, LEAVE));
      expect(versions.length).toBe(versionsBefore.length + 1);
      const [pinned] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, inFlight.id));
      const old = versions.find((v) => v.id === pinned!.workflowId)!;
      expect(old.effectiveTo).not.toBeNull();

      // The request in flight keeps the route it started on; new requests follow the limit.
      expect(await stepStatus(inFlight.id, 'HR approval')).not.toBe('skipped');
      const short = await submitLeave(3);
      const long = await submitLeave(6);
      expect(await stepStatus(short.id, 'HR approval')).toBe('skipped');
      expect(await stepStatus(long.id, 'HR approval')).not.toBe('skipped');

      const after = await as('hradmin', (s) => listLimits(s));
      expect(after.find((l) => l.slot === 'leave_hr_days')).toMatchObject({
        value: 5,
        pending: null,
      });
      // The decided request keeps no sealed or proposed value beyond its name.
      const [decided] = await db
        .select()
        .from(companyChangeRequests)
        .where(eq(companyChangeRequests.id, proposed.request.id));
      expect(decided).toMatchObject({ status: 'approved', payload: {} });
    });
  });
});
