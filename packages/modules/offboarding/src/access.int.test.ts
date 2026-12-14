import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  auditLog,
  exitCases,
  people,
  roleAssignments,
  rolePermissions,
  roles,
  sessions,
  users,
} from '@solarhr/db';
import { loadActor, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedSettlementsForTest } from '@solarhr/module-settlements/testing';
import {
  decideExit,
  exitWork,
  getExit,
  interviewFor,
  raiseExit,
  runOffboardingDaily,
} from './index';
import { addDays } from './pure/dates';
import { seedOffboardingForTest } from './testing';

/*
 * What happens to a login when things are not as the exit expects (review of WP-54): the
 * former-employee role is gone, the person is the only administrator, or holds roles again by the
 * time the former access runs out. The case says what was not done; nothing is silently lost.
 */

const gate = await databaseTestGate();
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const noon = (iso: string) => new Date(`${iso}T12:00:00+05:30`);
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return 'NOT REFUSED';
  } catch (error) {
    return (error as { code?: string }).code ?? (error as Error).message;
  }
};

describe.skipIf(!gate.available)('access of a leaver (database)', { timeout: 180_000 }, () => {
  let t: SeededTestDatabase;
  let hrAdmin: Actor;
  let hrExec: Actor;
  // The demo grades' notice is at most 90 days: a last day this far needs no release.
  const farDay = addDays(today, 120);
  const person = (code: string) => t.id(`person:${code}`);
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  const caseRow = async (id: string) =>
    (await t.client.db.select().from(exitCases).where(eq(exitCases.id, id)))[0]!;
  const roleId = async (key: string) =>
    (
      await t.client.db
        .select()
        .from(roles)
        .where(and(eq(roles.orgId, t.orgId), eq(roles.key, key)))
    )[0]?.id;
  const link = async (code: string, userKey: string) => {
    await t.client.db
      .update(people)
      .set({ userId: null })
      .where(eq(people.userId, t.userId(userKey)));
    await t.client.db
      .update(people)
      .set({ userId: t.userId(userKey) })
      .where(eq(people.id, person(code)));
  };
  const give = async (userKey: string, key: string, from: string) =>
    t.client.db.insert(roleAssignments).values({
      orgId: t.orgId,
      userId: t.userId(userKey),
      roleId: (await roleId(key))!,
      scopeType: 'all',
      effectiveFrom: from,
    });
  const raise = (code: string) =>
    as(hrExec, (s) =>
      raiseExit(s, {
        personId: person(code),
        reason: 'end_of_contract',
        noticeStart: today,
        lastDay: farDay,
        release: 'none',
      }),
    );
  const approve = async (id: string) => {
    const row = await caseRow(id);
    const { rows } = await t.client.pool.query<{ id: string }>(
      `select approver_id as id from approval_assignments
        where request_id = $1 and status = 'pending' limit 1`,
      [row.approvalRequestId],
    );
    const approver = await loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.id });
    await as(approver, (s) => decideExit(s, { caseId: id, action: 'approve' }));
  };
  let first = '';

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    await seedOffboardingForTest(t);
    hrAdmin = await t.actor('hradmin');
    hrExec = await t.actor('hrexec');
  }, 900_000);
  afterAll(async () => {
    await t?.drop();
  });

  it('makes the former-employee role again when it is gone, and still ends the staff roles', async () => {
    await link('POS-0005', 'employee');
    const gone = (await roleId('former_employee'))!;
    await t.client.db.delete(rolePermissions).where(eq(rolePermissions.roleId, gone));
    await t.client.db.delete(roles).where(eq(roles.id, gone));
    first = (await raise('POS-0005')).id;
    await approve(first);
    const result = await runOffboardingDaily(t.client.db, { now: noon(addDays(farDay, 1)) });
    expect(result).toMatchObject({ left: 1, failed: 0 });
    expect(await caseRow(first)).toMatchObject({
      stage: 'left',
      accessState: 'former',
      accessProblem: null,
    });
    const later = await loadActor(t.client.db, {
      orgId: t.orgId,
      userId: t.userId('employee'),
      on: addDays(farDay, 2),
    });
    expect(later.grants.length).toBeGreaterThan(0);
    expect(later.grants.every((g) => g.roleKey === 'former_employee')).toBe(true);
  });

  it('will not approve the only administrator, and leaves their access if they become it', async () => {
    await link('POS-0007', 'admin');
    const { id } = await raise('POS-0007');
    expect((await as(hrAdmin, (s) => getExit(s, id))).onlyAdministrator).toBe(true);
    expect(await refusal(approve(id))).toBe('errors.offboarding.onlyAdministrator');
    expect((await caseRow(id)).stage).toBe('pending');

    await give('hradmin', 'admin', '2024-04-01');
    await approve(id);
    // The other administrator's role is taken away again before the last working day passes.
    const second = and(
      eq(roleAssignments.userId, t.userId('hradmin')),
      eq(roleAssignments.roleId, (await roleId('admin'))!),
    );
    await t.client.db.delete(roleAssignments).where(second);
    const now = noon(addDays(farDay, 1));
    await runOffboardingDaily(t.client.db, { now });
    expect(await caseRow(id)).toMatchObject({
      stage: 'left',
      accessState: 'staff',
      accessProblem: 'only_administrator',
    });
    expect((await as(hrAdmin, (s) => exitWork(s))).access).toBe(1);

    await give('hradmin', 'admin', '2024-04-01');
    await runOffboardingDaily(t.client.db, { now });
    expect(await caseRow(id)).toMatchObject({ accessState: 'former', accessProblem: null });
    expect((await as(hrAdmin, (s) => exitWork(s))).access).toBe(0);
  });

  it('leaves the sign-in open when the person holds roles again as the former access ends', async () => {
    const until = (await caseRow(first)).accessUntil!;
    await give('employee', 'employee', addDays(until, -5));
    await runOffboardingDaily(t.client.db, { now: noon(addDays(until, 1)) });
    expect(await caseRow(first)).toMatchObject({
      accessState: 'staff',
      accessProblem: 'still_employed',
    });
    const [user] = await t.client.db
      .select()
      .from(users)
      .where(eq(users.id, t.userId('employee')));
    expect(user!.status).toBe('active');
  });

  it('closes the sign-in at once on a death, writes nothing to it and offers no interview', async () => {
    await link('POS-0009', 'director');
    const userId = t.userId('director');
    const raiseDeath = (lastDay: string) =>
      as(hrAdmin, (s) =>
        raiseExit(s, {
          personId: person('POS-0009'),
          reason: 'death',
          noticeStart: today,
          lastDay,
        }),
      );
    expect(await refusal(raiseDeath(addDays(today, 1)))).toBe('errors.offboarding.badDate');
    const { id } = await raiseDeath(today);
    const told = async () =>
      (
        await t.client.pool.query<{ n: number }>(
          `select count(*)::int as n from notifications where user_id = $1`,
          [userId],
        )
      ).rows[0]!.n;
    const before = await told();
    await approve(id);
    expect(await caseRow(id)).toMatchObject({ stage: 'approved', accessState: 'disabled' });
    const [user] = await t.client.db.select().from(users).where(eq(users.id, userId));
    expect(user!.status).toBe('disabled');
    expect(await told()).toBe(before);
    expect((await as(hrAdmin, (s) => getExit(s, id))).interview).toBeNull();
    expect(await refusal(as(hrAdmin, (s) => interviewFor(s, id)))).toBe('errors.core.notFound');
    // The daily job leaves it closed: no former access later.
    await runOffboardingDaily(t.client.db, { now: noon(addDays(today, 1)) });
    expect(await caseRow(id)).toMatchObject({
      stage: 'left',
      accessState: 'disabled',
      accessProblem: null,
    });
    const roles_ = await t.client.db
      .select({ id: roleAssignments.id })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.userId, userId),
          eq(roleAssignments.roleId, (await roleId('former_employee'))!),
        ),
      );
    expect(roles_).toEqual([]);
  });

  it('closes a dead only administrator’s sign-in, keeps the role, and tells who can act', async () => {
    const userId = t.userId('payroll');
    const admin = (await roleId('admin'))!;
    await t.client.db.delete(roleAssignments).where(eq(roleAssignments.roleId, admin));
    await give('payroll', 'admin', '2024-04-01');
    await link('POS-0001', 'payroll');
    await t.client.db.insert(sessions).values({
      orgId: t.orgId,
      userId,
      token: 'death-session-token',
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    const { id } = await as(hrAdmin, (s) =>
      raiseExit(s, {
        personId: person('POS-0001'),
        reason: 'death',
        noticeStart: today,
        lastDay: today,
      }),
    );
    await approve(id);
    expect(await caseRow(id)).toMatchObject({
      accessState: 'disabled',
      accessProblem: 'only_administrator',
    });
    const [user] = await t.client.db.select().from(users).where(eq(users.id, userId));
    expect(user!.status).toBe('disabled');
    expect(await t.client.db.select().from(sessions).where(eq(sessions.userId, userId))).toEqual(
      [],
    );
    // The audit says the sign-in closed with roles still running.
    const entries = await t.client.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, userId), eq(auditLog.action, 'core.user.exit_access')));
    expect(entries.map((e) => e.metadata)).toContainEqual(
      expect.objectContaining({ mode: 'disable', evenWithRoles: true }),
    );
    // The seat is not silently emptied: the role stays on the record.
    const [held] = await t.client.db
      .select()
      .from(roleAssignments)
      .where(and(eq(roleAssignments.userId, userId), eq(roleAssignments.roleId, admin)));
    expect(held!.effectiveTo).toBeNull();
    expect((await as(hrAdmin, (s) => exitWork(s))).noAdministrator).toBe(1);

    await give('hradmin', 'admin', '2024-04-01');
    await runOffboardingDaily(t.client.db, { now: noon(addDays(today, 1)) });
    expect(await caseRow(id)).toMatchObject({ accessState: 'disabled', accessProblem: null });
    const [after] = await t.client.db
      .select()
      .from(roleAssignments)
      .where(and(eq(roleAssignments.userId, userId), eq(roleAssignments.roleId, admin)));
    expect(after!.effectiveTo).toBe(today);
    expect((await as(hrAdmin, (s) => exitWork(s))).noAdministrator).toBe(0);
  });
});
