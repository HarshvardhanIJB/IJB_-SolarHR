import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { approvalWorkflows, roleAssignments, roles, users, type Database } from '@solarhr/db';
import { createTestDatabase, type TestDatabase } from '@solarhr/db/testing';
import {
  applyReferenceForRealSite,
  approveRequest,
  businessDate,
  companyApprovers,
  getEnv,
  getFieldCipher,
  LIMIT_SLOTS,
  listLimits,
  loadActor,
  proposeLimit,
  runSetup,
  withScope,
  type SetupInput,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { referenceModules } from './reference-modules';
import { declaringModules } from './workspace-modules';

/*
 * Limits in approval routes on a real site: each route a release ships without its number lists the
 * limit as open; a limit set by one user and approved by another is a new version of the route; a
 * LATER RELEASE never replaces it (the ledger has the route's key, so it is not applied again). The
 * demo carries the numbers the real site lacks, one per listed limit.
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
    ).rejects.toBeDefined();
    await as(secondId, (s) => approveRequest(s, proposed.approvalRequestId, {}));

    const afterSet = await versions();
    expect(afterSet).toHaveLength(2);
    expect(afterSet.filter((v) => v.effectiveTo === null)).toHaveLength(1);
    const limit = (await as(adminId, (s) => listLimits(s))).find((l) => l.slot === 'leave_hr_days');
    expect(limit).toMatchObject({ value: 5, pending: null });

    // A later release applies only what is new: this route's key is in the ledger.
    const release = await db().transaction((tx) =>
      applyReferenceForRealSite(tx as unknown as Database, orgId, referenceModules(), 'release'),
    );
    expect(release.applied).toEqual([]);
    const afterRelease = await versions();
    expect(afterRelease.map((v) => [v.id, v.version, v.effectiveTo?.getTime() ?? null])).toEqual(
      afterSet.map((v) => [v.id, v.version, v.effectiveTo?.getTime() ?? null]),
    );
    const again = (await as(adminId, (s) => listLimits(s))).find((l) => l.slot === 'leave_hr_days');
    expect(again).toMatchObject({ value: 5 });
  });
});

describe.skipIf(!gate.available)('limits in approval routes: the demo', () => {
  let t: SeededTestDatabase;
  beforeAll(async () => {
    t = await createSeededTestDatabase();
  }, 180_000);
  afterAll(async () => {
    await t?.drop();
  });

  it('carries the number each listed limit lacks on a real site', async () => {
    const limits = await withScope(t.client.db, await t.actor('admin'), (s) => listLimits(s));
    expect(Object.fromEntries(limits.map((l) => [l.slot, l.value]))).toEqual({
      leave_hr_days: 5,
      requisition_director_rank: 3,
      offer_director_rank: 3,
    });
  });
});
