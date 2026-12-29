import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import { auditLog, calendarFeeds, roleAssignments, roles, sessions, users } from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { loadActor, systemActor } from '../access/actor';
import { withScope } from '../access/scope';
import {
  changeExitAccess,
  isOnlyAdministrator,
  type ExitAccessResult,
  type RoleSpec,
} from './provision';

const gate = await databaseTestGate();

/*
 * The account change of a person who left (WP-54): staff roles end on the last working day, a
 * former-employee role holds for the access window, sessions end; then the login is disabled; a
 * withdrawn exit puts everything back as it was. Audited, on the caller's transaction.
 */
describe.skipIf(!gate.available)('access after an exit (database)', () => {
  let t: SeededTestDatabase;
  const FORMER = 'former_employee_test';
  const formerRole: RoleSpec = {
    key: FORMER,
    name: 'Former employee (test)',
    description: 'Own documents only.',
    permissions: [['core.department.read', null]],
  };
  beforeAll(async () => {
    t = await createSeededTestDatabase();
  });
  afterAll(() => t?.drop());

  const actor = () => systemActor(t.orgId);
  const run = <R>(work: (tx: Parameters<typeof changeExitAccess>[0]) => Promise<R>) =>
    withScope(t.client.db, actor(), (s) => work(s.tx));
  const assignmentsOf = async (userId: string) =>
    (
      await t.client.db
        .select({
          id: roleAssignments.id,
          roleId: roleAssignments.roleId,
          from: roleAssignments.effectiveFrom,
          to: roleAssignments.effectiveTo,
        })
        .from(roleAssignments)
        .where(eq(roleAssignments.userId, userId))
    ).sort((a, b) => a.id.localeCompare(b.id));
  const roleId = async (key: string) =>
    (await t.client.db.select().from(roles).where(eq(roles.key, key)))[0]!.id;
  const userRow = async (userId: string) =>
    (await t.client.db.select().from(users).where(eq(users.id, userId)))[0]!;
  const give = async (userId: string, key: string, from: string, to: string | null = null) =>
    (
      await t.client.db
        .insert(roleAssignments)
        .values({
          orgId: t.orgId,
          userId,
          roleId: await roleId(key),
          scopeType: 'all',
          effectiveFrom: from,
          effectiveTo: to,
        })
        .returning({ id: roleAssignments.id })
    )[0]!.id;
  const leave = (
    userId: string,
    lastWorkingDay: string,
    accessUntil: string,
    formerSpec = formerRole,
  ) =>
    run((tx) =>
      changeExitAccess(tx, actor(), {
        mode: 'leave',
        userId,
        lastWorkingDay,
        formerRole: formerSpec,
        accessUntil,
      }),
    );
  const disable = (userId: string, today: string) =>
    run((tx) =>
      changeExitAccess(tx, actor(), { mode: 'disable', userId, formerRoleKey: FORMER, today }),
    );
  const restore = (userId: string, record: ExitAccessResult['record']) =>
    run((tx) => changeExitAccess(tx, actor(), { mode: 'restore', userId, record }));

  it('ends staff roles on the last working day, gives the former role and ends sessions; a rollback leaves all as it was', async () => {
    const userId = t.userId('interviewer');
    const before = await assignmentsOf(userId);
    await t.client.db.insert(sessions).values({
      orgId: t.orgId,
      userId,
      token: 'exit-session-token',
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    const change = {
      mode: 'leave' as const,
      userId,
      lastWorkingDay: '2030-01-31',
      formerRole,
      accessUntil: '2030-07-31',
    };
    await expect(
      run(async (tx) => {
        await changeExitAccess(tx, actor(), change);
        throw new Error('a later step failed');
      }),
    ).rejects.toThrow('a later step failed');
    expect(await assignmentsOf(userId)).toEqual(before);

    const result = await run(async (tx) => {
      const out = await changeExitAccess(tx, actor(), change);
      const [who] = (await tx.execute<{ r: string }>(sql`select current_user as r`)).rows;
      expect(who!.r).toBe('solarhr_app');
      return out;
    });
    expect(result.formerGranted).toBe(true);
    expect(result.record.ended.map((a) => a.id).sort()).toEqual(before.map((a) => a.id));
    // The former role was not there: it was made, with its permissions.
    const former = await roleId(FORMER);
    const after = await assignmentsOf(userId);
    for (const row of after.filter((a) => a.roleId !== former)) expect(row.to).toBe('2030-01-31');
    expect(after.find((a) => a.roleId === former)).toMatchObject({
      from: '2030-02-01',
      to: '2030-07-31',
    });
    expect(await t.client.db.select().from(sessions).where(eq(sessions.userId, userId))).toEqual(
      [],
    );

    // On a day after the exit the login holds only the former role.
    const later = await loadActor(t.client.db, { orgId: t.orgId, userId, on: '2030-03-01' });
    expect(later.grants.length).toBeGreaterThan(0);
    expect(later.grants.every((g) => g.roleKey === FORMER)).toBe(true);
    const [audit] = await t.client.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, userId), eq(auditLog.action, 'core.user.exit_access')));
    expect(audit?.metadata).toMatchObject({ mode: 'leave', accessUntil: '2030-07-31' });
    // A second call finds nothing left to end: its record is empty of assignments.
    const again = await leave(userId, '2030-01-31', '2030-07-31');
    expect(again.record.ended).toEqual([]);
    expect(again.record.removed).toEqual([]);
  });

  it('removes a role that would only start after the person left, and a withdrawal gives it back', async () => {
    const userId = t.userId('hradmin');
    const early = await give(userId, 'admin', '2030-02-01');
    const before = await assignmentsOf(userId);
    const out = await leave(userId, '2030-01-31', '2030-07-31');
    expect(out.record.removed.map((r) => r.id)).toEqual([early]);
    const onTheDay = await loadActor(t.client.db, { orgId: t.orgId, userId, on: '2030-02-01' });
    expect(onTheDay.grants.every((g) => g.roleKey === FORMER)).toBe(true);
    expect((await restore(userId, out.record)).skipped).toEqual([]);
    expect(await assignmentsOf(userId)).toEqual(before);
  });

  it('keeps the staff roles ended when the former role cannot be given, and says so', async () => {
    const userId = t.userId('manager');
    const out = await leave(userId, '2030-01-31', '2030-07-31', {
      key: 'former_broken_test',
      name: 'Broken',
      description: 'A scope limit the database refuses.',
      permissions: [['core.department.read', 'nobody' as 'self']],
    });
    expect(out.formerGranted).toBe(false);
    expect(out.record.ended.length).toBeGreaterThan(0);
    for (const row of await assignmentsOf(userId)) expect(row.to).toBe('2030-01-31');
    expect(
      await t.client.db.select().from(roles).where(eq(roles.key, 'former_broken_test')),
    ).toEqual([]);
  });

  it('disables the login when the access ends, and a withdrawal restores roles and the login', async () => {
    const userId = t.userId('director');
    const before = await assignmentsOf(userId);
    const out = await leave(userId, '2030-02-28', '2030-03-31');
    const closed = await disable(userId, '2030-04-01');
    expect(closed).toMatchObject({ stillStaff: false, record: { disabled: true } });
    expect((await userRow(userId)).status).toBe('disabled');

    await restore(userId, { ...out.record, disabled: true });
    expect((await userRow(userId)).status).toBe('active');
    expect(await assignmentsOf(userId)).toEqual(before);
  });

  it('leaves the login alone when roles were given again since the exit', async () => {
    const userId = t.userId('employee');
    await leave(userId, '2030-02-28', '2030-03-31');
    await give(userId, 'employee', '2030-03-15');
    const out = await disable(userId, '2030-04-01');
    expect(out).toMatchObject({ stillStaff: true, record: { disabled: false } });
    expect((await userRow(userId)).status).toBe('active');
  });

  it('restores only what the exit changed: not a login disabled by someone else, not a role edited since', async () => {
    const userId = t.userId('hrexec');
    const extra = await give(userId, 'payroll', '2024-04-01');
    const out = await leave(userId, '2030-02-28', '2030-03-31');
    // Since the exit: an administrator extends one role, gives a former role of their own, and
    // disables the sign-in for another reason.
    await t.client.db
      .update(roleAssignments)
      .set({ effectiveTo: '2031-01-01' })
      .where(eq(roleAssignments.id, extra));
    const own = await give(userId, FORMER, '2029-01-01', '2029-12-31');
    await t.client.db.update(users).set({ status: 'disabled' }).where(eq(users.id, userId));

    const back = await restore(userId, out.record);
    expect(back.skipped).toEqual([extra]);
    const after = await assignmentsOf(userId);
    expect(after.find((a) => a.id === extra)!.to).toBe('2031-01-01');
    expect(after.find((a) => a.id === own)!.to).toBe('2029-12-31');
    expect(after.find((a) => a.id === out.record.former!.id)).toBeUndefined();
    expect((await userRow(userId)).status).toBe('disabled');
  });

  it('refuses to take the role from the only administrator', async () => {
    const userId = t.userId('admin');
    const only = () => run((tx) => isOnlyAdministrator(tx, t.orgId, userId, '2030-01-01'));
    expect(await only()).toBe(true);
    const before = await assignmentsOf(userId);
    await expect(leave(userId, '2029-12-31', '2030-07-31')).rejects.toThrow(
      'errors.core.onlyAdministrator',
    );
    expect(await assignmentsOf(userId)).toEqual(before);
    await give(t.userId('payroll'), 'admin', '2024-04-01');
    expect(await only()).toBe(false);
    await expect(leave(userId, '2029-12-31', '2030-07-31')).resolves.toMatchObject({
      formerGranted: true,
    });
  });

  it('refuses a candidate login and an access window that ends before it starts', async () => {
    await expect(leave(t.userId('candidate'), '2030-01-31', '2030-07-31')).rejects.toThrow();
    await expect(leave(t.userId('payroll'), '2030-01-31', '2030-01-31')).rejects.toThrow(
      'errors.core.badDate',
    );
  });

  it('ends a calendar address at both exit steps, with the cause', async () => {
    const userId = t.userId('payroll');
    const feed = async () =>
      (await t.client.db.select().from(calendarFeeds).where(eq(calendarFeeds.userId, userId)))[0]!;
    const turnOn = () =>
      t.client.db
        .insert(calendarFeeds)
        .values({ orgId: t.orgId, userId, tokenHash: 'e'.repeat(64), issuedAt: new Date() })
        .onConflictDoUpdate({
          target: [calendarFeeds.orgId, calendarFeeds.userId],
          set: { endedAt: null, endedBy: null },
        });

    await turnOn();
    await leave(userId, '2030-01-31', '2030-07-31');
    expect((await feed()).endedBy).toBe('exit');

    // Turned on again while the former access runs, then ended with the login.
    await turnOn();
    await disable(userId, '2030-08-01');
    expect((await userRow(userId)).status).toBe('disabled');
    expect((await feed()).endedBy).toBe('exit');
    const ended = await t.client.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, userId), eq(auditLog.action, 'calendar.feed.off')));
    expect(ended.map((entry) => entry.metadata)).toEqual([
      expect.objectContaining({ by: 'exit' }),
      expect.objectContaining({ by: 'exit' }),
    ]);
  });
});
