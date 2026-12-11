import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import { auditLog, roleAssignments, roles, sessions, users } from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { loadActor, systemActor } from '../access/actor';
import { withScope } from '../access/scope';
import { changeExitAccess, type ExitEndedAssignment } from './provision';

const gate = await databaseTestGate();

/*
 * The account change of a person who left (WP-54): staff roles end on the last working day, a
 * former-employee role holds for the access window, sessions end; then the login is disabled; a
 * withdrawn exit puts everything back as it was. Audited, on the caller's transaction.
 */
describe.skipIf(!gate.available)('access after an exit (database)', () => {
  let t: SeededTestDatabase;
  const FORMER = 'former_employee_test';
  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db
      .insert(roles)
      .values({ orgId: t.orgId, key: FORMER, name: 'Former employee (test)', isSystem: true });
  });
  afterAll(() => t?.drop());

  const actor = () => systemActor(t.orgId);
  const run = <R>(work: (tx: Parameters<typeof changeExitAccess>[0]) => Promise<R>) =>
    withScope(t.client.db, actor(), (s) => work(s.tx));
  const assignmentsOf = (userId: string) =>
    t.client.db
      .select({
        id: roleAssignments.id,
        roleId: roleAssignments.roleId,
        from: roleAssignments.effectiveFrom,
        to: roleAssignments.effectiveTo,
      })
      .from(roleAssignments)
      .where(eq(roleAssignments.userId, userId));

  it('ends staff roles on the last working day, gives the former role and ends sessions; a rollback leaves all as it was', async () => {
    const userId = t.userId('interviewer');
    const before = await assignmentsOf(userId);
    await t.client.db.insert(sessions).values({
      orgId: t.orgId,
      userId,
      token: 'exit-session-token',
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    await expect(
      run(async (tx) => {
        await changeExitAccess(tx, actor(), {
          mode: 'leave',
          userId,
          lastWorkingDay: '2030-01-31',
          formerRoleKey: FORMER,
          accessUntil: '2030-07-31',
        });
        throw new Error('a later step failed');
      }),
    ).rejects.toThrow('a later step failed');
    expect(await assignmentsOf(userId)).toEqual(before);

    const result = await run(async (tx) => {
      const out = await changeExitAccess(tx, actor(), {
        mode: 'leave',
        userId,
        lastWorkingDay: '2030-01-31',
        formerRoleKey: FORMER,
        accessUntil: '2030-07-31',
      });
      const [who] = (await tx.execute<{ r: string }>(sql`select current_user as r`)).rows;
      expect(who!.r).toBe('solarhr_app');
      return out;
    });
    expect(result.endedAssignments.map((a) => a.id).sort()).toEqual(before.map((a) => a.id).sort());
    const after = await assignmentsOf(userId);
    const [former] = await t.client.db.select().from(roles).where(eq(roles.key, FORMER));
    for (const row of after.filter((a) => a.roleId !== former!.id))
      expect(row.to).toBe('2030-01-31');
    expect(after.find((a) => a.roleId === former!.id)).toMatchObject({
      from: '2030-02-01',
      to: '2030-07-31',
    });
    expect(await t.client.db.select().from(sessions).where(eq(sessions.userId, userId))).toEqual(
      [],
    );

    // On a day after the exit the login holds only the former role.
    const later = await loadActor(t.client.db, { orgId: t.orgId, userId, on: '2030-03-01' });
    expect(later.grants.every((g) => g.roleKey === FORMER)).toBe(true);
    const [audit] = await t.client.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, userId), eq(auditLog.action, 'core.user.exit_access')));
    expect(audit?.metadata).toMatchObject({ mode: 'leave', accessUntil: '2030-07-31' });
  });

  it('disables the login when the access ends, and a withdrawal restores roles and the login', async () => {
    const userId = t.userId('director');
    const before = await assignmentsOf(userId);
    let ended: ExitEndedAssignment[] = [];
    await run(async (tx) => {
      ended = (
        await changeExitAccess(tx, actor(), {
          mode: 'leave',
          userId,
          lastWorkingDay: '2030-02-28',
          formerRoleKey: FORMER,
          accessUntil: '2030-03-31',
        })
      ).endedAssignments;
    });
    await run((tx) =>
      changeExitAccess(tx, actor(), { mode: 'disable', userId, formerRoleKey: FORMER }),
    );
    const [disabled] = await t.client.db.select().from(users).where(eq(users.id, userId));
    expect(disabled!.status).toBe('disabled');

    await run((tx) =>
      changeExitAccess(tx, actor(), {
        mode: 'restore',
        userId,
        formerRoleKey: FORMER,
        endedAssignments: ended,
      }),
    );
    const [back] = await t.client.db.select().from(users).where(eq(users.id, userId));
    expect(back!.status).toBe('active');
    expect(await assignmentsOf(userId)).toEqual(before);
  });

  it('refuses a candidate login, an unknown role and an access window that ends before it starts', async () => {
    await expect(
      run((tx) =>
        changeExitAccess(tx, actor(), {
          mode: 'leave',
          userId: t.userId('candidate'),
          lastWorkingDay: '2030-01-31',
          formerRoleKey: FORMER,
          accessUntil: '2030-07-31',
        }),
      ),
    ).rejects.toThrow();
    await expect(
      run((tx) =>
        changeExitAccess(tx, actor(), {
          mode: 'disable',
          userId: t.userId('payroll'),
          formerRoleKey: 'no_such_role',
        }),
      ),
    ).rejects.toThrow();
    await expect(
      run((tx) =>
        changeExitAccess(tx, actor(), {
          mode: 'leave',
          userId: t.userId('payroll'),
          lastWorkingDay: '2030-01-31',
          formerRoleKey: FORMER,
          accessUntil: '2030-01-31',
        }),
      ),
    ).rejects.toThrow('errors.core.badDate');
  });
});
