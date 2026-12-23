import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  approvalWorkflowSteps,
  documentTypes,
  referenceLedger,
  roleAssignments,
  roles,
  users,
  type Database,
} from '@solarhr/db';
import { createTestDatabase, type TestDatabase } from '@solarhr/db/testing';
import {
  applyReferenceForRealSite,
  approveRequest,
  businessDate,
  defineReferenceData,
  grantOnce,
  companyApprovers,
  getEnv,
  getFieldCipher,
  LIMIT_SLOTS,
  listLimits,
  loadActor,
  proposeLimit,
  runSetup,
  withScope,
  workflowOnce,
  type SetupInput,
} from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { referenceModules } from './reference-modules';
import { declaringModules } from './workspace-modules';

/*
 * Limits in approval routes on a real site: each route a release ships without its number lists the
 * limit as open; a limit set by one user and approved by another is a new version of the route; a
 * LATER RELEASE never replaces it (the ledger has the route's key, so it is not applied again).
 */

const gate = await databaseTestGate();
const root = fileURLToPath(new URL('../../../../', import.meta.url));
for (const name of declaringModules(root)) {
  if (name !== '@solarhr/module-demo') await import(name);
}

const input: SetupInput = {
  organisationName: 'Example Solar Works (test)',
  entity: {
    code: 'ESW',
    legalName: 'Example Solar Works Private Limited',
    pan: 'AAJCE4821K',
    addressLine1: '1 Example Road',
    city: 'Pune',
    stateCode: 'MH',
    pincode: '411001',
  },
  administrator: {
    name: 'Example Owner',
    email: 'owner@example.test',
    phoneNumber: '+919000077001',
    password: 'a long test password, not secret',
  },
};

describe.skipIf(!gate.available)('limits in approval routes: a real site', () => {
  let t: TestDatabase;
  let orgId: string;
  let adminId: string;
  let secondId: string;
  const db = (): Database => t.client.db;
  /** The second person the owner appoints: a user with the HR administrator role. */
  const appointSecond = async () => {
    const [second] = await db()
      .insert(users)
      .values({
        orgId,
        name: 'Example Second Approver',
        email: 'second@example.test',
        emailVerified: true,
        userType: 'staff',
      })
      .returning({ id: users.id });
    secondId = second!.id;
    const [role] = await db()
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, 'hr_admin')));
    await db()
      .insert(roleAssignments)
      .values({
        orgId,
        userId: secondId,
        roleId: role!.id,
        scopeType: 'all',
        effectiveFrom: businessDate('Asia/Kolkata'),
      });
  };
  const as = async <R>(userId: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), await loadActor(db(), { orgId, userId }), work);

  beforeAll(async () => {
    t = await createTestDatabase(getEnv().DATABASE_URL);
    const result = await runSetup(db(), input, {
      slug: 'example-limits',
      cipher: getFieldCipher(),
      modules: referenceModules(),
      demoMode: false,
    });
    orgId = result.orgId;
    adminId = result.userId;
  }, 180_000);
  afterAll(async () => {
    await t?.drop();
  });

  it('lists every limit as open: the step applies to every request until a number is set', async () => {
    const limits = await as(adminId, (s) => listLimits(s));
    expect(limits.map((l) => l.slot).sort()).toEqual(LIMIT_SLOTS.map((l) => l.key).sort());
    // The lone administrator: nobody else could approve, and the screens say so.
    expect((await as(adminId, (s) => companyApprovers(s))).otherApprovers).toBe(0);
    for (const limit of limits)
      expect(limit, limit.slot).toMatchObject({ value: null, pending: null });
  });

  it("every document type the product files under is marked as the product's after a fresh reference run", async () => {
    const unmarked = await db()
      .select({ key: documentTypes.key })
      .from(documentTypes)
      .where(and(eq(documentTypes.orgId, orgId), eq(documentTypes.shipped, false)));
    expect(unmarked.map((row) => row.key)).toEqual([]);
    const all = await db()
      .select({ key: documentTypes.key })
      .from(documentTypes)
      .where(eq(documentTypes.orgId, orgId));
    expect(all.length).toBeGreaterThan(10);
  });

  it('a site whose reference data was applied before the types were marked has them marked by the next release', async () => {
    // An administrator's own type is not the product's. Everything else goes back to unmarked, as it
    // was on a site made before the column existed, and the one-time item is not yet in the ledger.
    await db()
      .insert(documentTypes)
      .values({
        orgId,
        key: 'administrators_own_type',
        name: 'Administrator type',
        allowedMediaTypes: ['application/pdf'],
        maxSizeBytes: 1024,
      });
    await db().update(documentTypes).set({ shipped: false }).where(eq(documentTypes.orgId, orgId));
    await db()
      .delete(referenceLedger)
      .where(
        and(
          eq(referenceLedger.orgId, orgId),
          eq(referenceLedger.key, 'core:change:0001-mark-product-document-types'),
        ),
      );
    const release = await db().transaction((tx) =>
      applyReferenceForRealSite(tx as unknown as Database, orgId, referenceModules(), 'release'),
    );
    expect(release.applied).toEqual(['core:change:0001-mark-product-document-types']);
    const rows = await db()
      .select({ key: documentTypes.key, shipped: documentTypes.shipped })
      .from(documentTypes)
      .where(eq(documentTypes.orgId, orgId));
    expect(rows.filter((row) => !row.shipped).map((row) => row.key)).toEqual([
      'administrators_own_type',
    ]);
    expect(rows.filter((row) => row.shipped).length).toBeGreaterThan(10);
  });

  it('a limit approved by a second user is a new version, and a later release leaves it as it is', async () => {
    const versions = () =>
      db()
        .select()
        .from(approvalWorkflows)
        .where(
          and(
            eq(approvalWorkflows.orgId, orgId),
            eq(approvalWorkflows.entityType, 'leave.request'),
          ),
        );
    const before = await versions();
    expect(before).toHaveLength(1);
    await appointSecond();
    expect((await as(adminId, (s) => companyApprovers(s))).otherApprovers).toBe(1);

    const proposed = await as(adminId, (s) => proposeLimit(s, { slot: 'leave_hr_days', value: 5 }));
    // The proposer cannot approve; the second person can.
    await expect(
      as(adminId, (s) => approveRequest(s, proposed.approvalRequestId, {})),
    ).rejects.toMatchObject({ code: 'errors.approvals.makerChecker' });
    await as(secondId, (s) => approveRequest(s, proposed.approvalRequestId, {}));

    const afterSet = await versions();
    expect(afterSet).toHaveLength(2);
    expect(afterSet.filter((v) => v.effectiveTo === null)).toHaveLength(1);
    const limit = (await as(adminId, (s) => listLimits(s))).find((l) => l.slot === 'leave_hr_days');
    expect(limit).toMatchObject({ value: 5, pending: null });

    // A later release that DIFFERS from the first: it ships the same key for the leave route with a
    // different route, and two things that are new. Only the new things are applied; the route in
    // force, with the administrator's limit, stays as it is.
    const later = defineReferenceData({
      module: 'core',
      async apply(ctx) {
        await workflowOnce(ctx, 'core', 'workflow:leave.request:v1', {
          entityType: 'leave.request',
          name: 'Leave approval, as a later release would ship it',
          effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
          fallbackRoleKey: 'hr_admin',
          steps: [
            { name: 'Reporting manager', approver: { kind: 'resolver', ref: 'reporting_manager' } },
            { name: 'HR approval', approver: { kind: 'role', ref: 'hr_admin' } },
            { name: 'Director', approver: { kind: 'role', ref: 'director' } },
          ],
        });
        await grantOnce(ctx, 'core', { hr_admin: ['company.release.newpermission'] }, '');
        await workflowOnce(ctx, 'core', 'workflow:company.release_item:v1', {
          entityType: 'company.release_item',
          name: 'A route a later release adds',
          effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
          fallbackRoleKey: 'hr_admin',
          steps: [{ name: 'Administrator', approver: { kind: 'role', ref: 'admin' } }],
        });
      },
    });
    const release = await db().transaction((tx) =>
      applyReferenceForRealSite(
        tx as unknown as Database,
        orgId,
        [...referenceModules(), later],
        'release',
      ),
    );
    expect(release.applied).toEqual([
      'core:grant:hr_admin:company.release.newpermission',
      'core:workflow:company.release_item:v1',
    ]);
    const afterRelease = await versions();
    expect(afterRelease.map((v) => [v.id, v.version, v.effectiveTo?.getTime() ?? null])).toEqual(
      afterSet.map((v) => [v.id, v.version, v.effectiveTo?.getTime() ?? null]),
    );
    const inForce = afterRelease.find((v) => v.effectiveTo === null)!;
    const steps = await db()
      .select({ name: approvalWorkflowSteps.name })
      .from(approvalWorkflowSteps)
      .where(eq(approvalWorkflowSteps.workflowId, inForce.id))
      .orderBy(approvalWorkflowSteps.stepOrder);
    expect(steps.map((step) => step.name)).toEqual(['Reporting manager', 'HR approval']);
    const again = (await as(adminId, (s) => listLimits(s))).find((l) => l.slot === 'leave_hr_days');
    expect(again).toMatchObject({ value: 5 });
  });
});
