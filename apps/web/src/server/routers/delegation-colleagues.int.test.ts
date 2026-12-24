import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { eq } from '@solarhr/db/orm';
import { orgs, roleAssignments, rolePermissions, roles } from '@solarhr/db';
import { businessDate, provisionStaffUser, systemActor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createClaimsTable, createClaimWorkflow, runner } from '@solarhr/core/testing/approvals';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

/*
 * Approvals are handed over (delegated, or moved by an administrator) between colleagues only. A
 * colleague is a login whose person has a current employment; or, when no person linked to it ever
 * had an employment, one holding the colleague read every staff role has. The engine asks when a
 * delegation is made, when an approval is moved to a named person, and again each time a
 * delegation is used. So somebody from outside (an external committee member, a login with no
 * role) or somebody who has left can be neither chosen nor reached through a delegation that
 * already names them, and a delegation stops counting on the day either person stops being a
 * colleague. The work is never lost or decided by that: it stays, pending, with the approver it
 * was assigned to.
 *
 * The database is the seeded company with the people module's reference data, as a real
 * organisation has it: the staff roles hold the colleague read. So the people who leave below
 * (the payroll officer, the manager) still hold a staff role with that read on the day they are
 * asked about, and must be refused all the same. The interviewer's role does not hold it.
 */

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();
const NOBODY = '00000000-0000-4000-8000-000000000001';
const ALWAYS = { startsOn: '2020-01-01', endsOn: '2099-12-31' };

describe.skipIf(!gate.available)('approvals are handed over between colleagues only', () => {
  let t: SeededTestDatabase;
  let r: ReturnType<typeof runner>;
  let manager: string;
  let interviewer: string;
  let payroll: string;
  let hrAdmin: string;
  let external: string;
  let roleless: string;
  let reader: string;
  let yesterday: string;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    const db = t.client.db;
    await db.update(orgs).set({ requireStaffMfa: false }).where(eq(orgs.id, t.orgId));
    r = runner(t);
    await createClaimsTable(db);
    await createClaimWorkflow(t);
    await seedPeopleRequests(db, t.orgId);
    manager = t.userId('manager');
    interviewer = t.userId('interviewer');
    payroll = t.userId('payroll');
    hrAdmin = t.userId('hradmin');
    yesterday = businessDate('Asia/Kolkata', new Date(Date.now() - 86_400_000));

    const login = async (name: string) =>
      (
        await provisionStaffUser(db, systemActor(t.orgId), {
          name,
          email: `${name.toLowerCase().replace(/\W+/g, '.')}@demo.solarhr.test`,
          password: 'a long enough test password',
        })
      ).id;
    const withRole = async (userId: string, key: string, permission: string) => {
      const [role] = await db
        .insert(roles)
        .values({ orgId: t.orgId, key, name: `${key} (test)` })
        .returning({ id: roles.id });
      await db.insert(rolePermissions).values({ orgId: t.orgId, roleId: role!.id, permission });
      await db.insert(roleAssignments).values({
        orgId: t.orgId,
        userId,
        roleId: role!.id,
        scopeType: 'all',
        effectiveFrom: '2024-04-01',
      });
    };
    // The external committee member: one permission, no person, not a colleague.
    external = await login('Xavier Outside-Member');
    await withRole(external, 'external_member_dc', 'confidential.case.read');
    // A login whose roles were all taken away.
    roleless = await login('Yamini No-Roles');
    // A colleague by role alone: no person, a role holding the colleague read.
    reader = await login('Wanda Role-Only');
    await withRole(reader, 'colleague_read_dc', 'people.celebrations.read');
  }, 300_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.4.4.4' },
  });
  const as = (userId: string) =>
    createCaller(contextFor({ userId, orgId: t.orgId, userType: 'staff', twoFactorEnabled: true }));
  /** How a call ended: OK, or the refusal's code and message. */
  const answer = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return { code: 'OK', message: '' };
    } catch (error) {
      return error instanceof TRPCError
        ? { code: error.code as string, message: error.message }
        : { code: 'THROWN', message: String(error) };
    }
  };
  const code = async (promise: Promise<unknown>) => (await answer(promise)).code;

  /** A claim by the seeded employee: one step, waiting for the manager. */
  const claim = async () => (await r.submitClaim('employee', { amountPaise: 100n })).request.id;
  const inboxOf = async (userId: string, requestId: string) =>
    (await as(userId).approvals.inbox.list()).filter((row) => row.requestId === requestId);
  const offered = async (q: string) =>
    (await as(manager).home.delegations.candidates({ q })).map((candidate) => candidate.userId);
  const handOver = (from: string, to: string) =>
    as(from).approvals.delegations.create({ delegateId: to, ...ALWAYS });
  /** Ends (or, with null, restores) every employment of the person behind a login. */
  const employmentEnds = (userId: string, on: string | null) =>
    t.client.pool.query(
      `update employments e set end_date = $3::date from people p
        where p.id = e.person_id and p.org_id = $1 and p.user_id = $2`,
      [t.orgId, userId, on],
    );
  /** A delegation as it would stand had it been made before the rule, or before somebody left. */
  const standing = async (from: string, to: string) => {
    const { rows } = await t.client.pool.query<{ id: string }>(
      `insert into approval_delegations
         (org_id, delegator_id, delegate_id, starts_on, ends_on, created_by, updated_by)
       values ($1, $2, $3, '2020-01-01', '2099-12-31', $2, $2) returning id`,
      [t.orgId, from, to],
    );
    return rows[0]!.id;
  };
  const remove = (id: string) =>
    t.client.pool.query(`delete from approval_delegations where id = $1`, [id]);

  it('changes nothing for two colleagues: found, chosen, and the delegate decides', async () => {
    expect(await offered('Lakshmi')).toContain(interviewer);
    const made = await handOver(manager, interviewer);
    const requestId = await claim();
    const [item] = await inboxOf(interviewer, requestId);
    expect(item?.onBehalfOfId).toBe(manager);
    const detail = await as(interviewer).approvals.request.get({ id: requestId });
    expect(detail.can.decide).toBe(true);
    const approved = await as(interviewer).approvals.request.approve({ id: requestId });
    expect(approved.status).toBe('approved');
    await as(manager).approvals.delegations.revoke({ id: made.id });
  });

  it('stops counting when the delegate leaves, staff role or not, and the work stays with its approver', async () => {
    // The payroll officer holds a staff role with the colleague read, before and after leaving.
    const { rows: held } = await t.client.pool.query<{ n: number }>(
      `select count(*)::int as n from role_assignments ra
         join role_permissions rp on rp.role_id = ra.role_id
        where ra.org_id = $1 and ra.user_id = $2 and rp.permission = 'people.celebrations.read'`,
      [t.orgId, payroll],
    );
    expect(held[0]!.n, 'the leaver holds the colleague read').toBeGreaterThan(0);

    const made = await handOver(manager, payroll);
    const requestId = await claim();
    expect(await inboxOf(payroll, requestId)).toHaveLength(1);

    await employmentEnds(payroll, yesterday);
    try {
      expect(await inboxOf(payroll, requestId)).toEqual([]);
      expect((await as(payroll).approvals.inbox.counts()).total).toBe(0);
      expect(await code(as(payroll).approvals.request.get({ id: requestId }))).toBe('NOT_FOUND');
      expect(await code(as(payroll).approvals.request.approve({ id: requestId }))).toBe(
        'NOT_FOUND',
      );
      // No longer offered, and cannot be chosen again.
      expect(await offered('Vikram')).not.toContain(payroll);
      expect(await code(handOver(manager, payroll))).toBe('BAD_REQUEST');
      // Somebody who has left is told nobody, and hands nothing over.
      expect(await as(payroll).home.delegations.candidates({ q: 'Farhan' })).toEqual([]);
      expect(await code(handOver(payroll, manager))).toBe('FORBIDDEN');
      // Nothing was lost or decided: it waits, pending, with the manager it was assigned to.
      const [own] = await inboxOf(manager, requestId);
      expect(own).toMatchObject({ requestId, onBehalfOfId: null });
    } finally {
      await employmentEnds(payroll, null);
    }
    // Asked each time it is used: a colleague again within its dates, it counts again.
    expect(await inboxOf(payroll, requestId)).toHaveLength(1);
    expect(await offered('Vikram')).toContain(payroll);
    expect((await as(manager).approvals.request.approve({ id: requestId })).status).toBe(
      'approved',
    );
    await as(manager).approvals.delegations.revoke({ id: made.id });
  });

  it('stops counting when the person who handed over leaves, though their role still holds the colleague read', async () => {
    const made = await handOver(manager, interviewer);
    const requestId = await claim();
    expect(await inboxOf(interviewer, requestId)).toHaveLength(1);

    await employmentEnds(manager, yesterday);
    try {
      expect(await inboxOf(interviewer, requestId)).toEqual([]);
      expect(await code(as(interviewer).approvals.request.approve({ id: requestId }))).toBe(
        'NOT_FOUND',
      );
      // Still the approver's own, by the role that made them the approver.
      expect(await inboxOf(manager, requestId)).toHaveLength(1);
      // And nobody who is not a colleague hands anything over, whoever they name.
      expect(await code(handOver(manager, interviewer))).toBe('FORBIDDEN');
      expect(await code(handOver(manager, NOBODY))).toBe('FORBIDDEN');
    } finally {
      await employmentEnds(manager, null);
    }
    expect((await as(manager).approvals.request.approve({ id: requestId })).status).toBe(
      'approved',
    );
    await as(manager).approvals.delegations.revoke({ id: made.id });
  });

  for (const [label, who, q] of [
    ['an external committee member', () => external, 'Outside'],
    ['a login with no role', () => roleless, 'Yamini'],
  ] as const) {
    it(`never offers or accepts ${label}, and gives them nothing through a delegation that names them`, async () => {
      const outsider = who();
      // Not offered by name.
      expect(await offered(q)).not.toContain(outsider);
      // Not accepted, with the answer a login that does not exist gets.
      const refused = await answer(handOver(manager, outsider));
      expect(refused.code).toBe('BAD_REQUEST');
      expect(refused).toEqual(await answer(handOver(manager, NOBODY)));
      // Hands nothing over either, whoever they name.
      expect(await code(handOver(outsider, manager))).toBe('FORBIDDEN');
      expect(await code(handOver(outsider, NOBODY))).toBe('FORBIDDEN');

      // A delegation that already names them: nothing reaches them, in the list, by id or to decide.
      const old = await standing(manager, outsider);
      const requestId = await claim();
      try {
        expect(await inboxOf(outsider, requestId)).toEqual([]);
        expect((await as(outsider).approvals.inbox.counts()).total).toBe(0);
        expect(await code(as(outsider).approvals.request.get({ id: requestId }))).toBe('NOT_FOUND');
        expect(await code(as(outsider).approvals.request.approve({ id: requestId }))).toBe(
          'NOT_FOUND',
        );
        expect(await inboxOf(manager, requestId)).toHaveLength(1);
      } finally {
        await remove(old);
      }
      expect((await as(manager).approvals.request.approve({ id: requestId })).status).toBe(
        'approved',
      );
    });
  }

  it('takes a colleague by role alone, until that role is taken away', async () => {
    expect(await offered('Wanda')).toContain(reader);
    const made = await handOver(manager, reader);
    const requestId = await claim();
    const [item] = await inboxOf(reader, requestId);
    expect(item?.onBehalfOfId).toBe(manager);

    // Every role taken away (ended yesterday): the same login is now a login with no role.
    await t.client.pool.query(
      `update role_assignments set effective_to = $3::date where org_id = $1 and user_id = $2`,
      [t.orgId, reader, yesterday],
    );
    expect(await inboxOf(reader, requestId)).toEqual([]);
    expect(await code(as(reader).approvals.request.approve({ id: requestId }))).toBe('NOT_FOUND');
    expect(await offered('Wanda')).not.toContain(reader);
    expect(await inboxOf(manager, requestId)).toHaveLength(1);
    expect((await as(manager).approvals.request.approve({ id: requestId })).status).toBe(
      'approved',
    );
    await as(manager).approvals.delegations.revoke({ id: made.id });
  });

  it('moves an approval to a colleague only, by the same rule', async () => {
    const requestId = await claim();
    const move = (toUserId: string) =>
      as(hrAdmin).approvals.request.reassign({ requestId, toUserId, comment: 'Cover' });
    // Somebody from outside gets the answer a login that does not exist gets.
    const nobody = await answer(move(NOBODY));
    expect(nobody.code).toBe('BAD_REQUEST');
    expect(await answer(move(external))).toEqual(nobody);
    expect(await answer(move(roleless))).toEqual(nobody);
    // So does somebody who has left, whatever role they still hold.
    await employmentEnds(payroll, yesterday);
    try {
      expect(await answer(move(payroll))).toEqual(nobody);
    } finally {
      await employmentEnds(payroll, null);
    }
    for (const outsider of [external, roleless, payroll])
      expect(await inboxOf(outsider, requestId)).toEqual([]);
    // A colleague is given it, as before.
    expect(await code(move(payroll))).toBe('OK');
    const [moved] = await inboxOf(payroll, requestId);
    expect(moved).toMatchObject({ requestId, onBehalfOfId: null });
  });
});
