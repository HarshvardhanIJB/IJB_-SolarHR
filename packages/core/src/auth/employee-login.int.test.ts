import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import { auditLog, roleAssignments, sessions, users } from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { systemActor } from '../access/actor';
import { withScope } from '../access/scope';
import { isPasswordResetEligible } from './auth';
import { provisionEmployeeLogin, provisionStaffUser } from './provision';

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('a new employee’s login (database)', () => {
  let t: SeededTestDatabase;
  beforeAll(async () => {
    t = await createSeededTestDatabase();
  });
  afterAll(() => t?.drop());

  const actor = () => systemActor(t.orgId);
  const candidateId = () => t.userId('candidate');
  const input = (email: string) => ({
    name: 'Invented Employee',
    email,
    roleKey: 'employee',
    effectiveFrom: '2030-01-02',
    candidateUserId: candidateId(),
  });

  it('rolls back with the caller’s transaction and leaves the candidate login as it was', async () => {
    await expect(
      withScope(t.client.db, actor(), async (s) => {
        await provisionEmployeeLogin(s.tx, actor(), input('rolled-back@demo.solarhr.test'));
        throw new Error('a later step failed');
      }),
    ).rejects.toThrow('a later step failed');
    expect(
      await t.client.db
        .select()
        .from(users)
        .where(eq(users.email, 'rolled-back@demo.solarhr.test')),
    ).toEqual([]);
    const [candidate] = await t.client.db.select().from(users).where(eq(users.id, candidateId()));
    expect(candidate).toMatchObject({ status: 'active', phoneNumber: '+919000000101' });
  });

  it('makes a staff login without a password, with the role from the date, the phone moved and the candidate login inactive', async () => {
    await t.client.db.insert(sessions).values({
      orgId: t.orgId,
      userId: candidateId(),
      token: 'candidate-session-token',
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    const made = await withScope(t.client.db, actor(), async (s) => {
      const result = await provisionEmployeeLogin(
        s.tx,
        actor(),
        input('new.employee@demo.solarhr.test'),
      );
      // The application role is back, on the success path.
      const [who] = (await s.tx.execute<{ r: string }>(sql`select current_user as r`)).rows;
      expect(who!.r).toBe('solarhr_app');
      return result;
    });
    expect(made.phoneNumber).toBe('+919000000101');
    const [staff] = await t.client.db.select().from(users).where(eq(users.id, made.id));
    expect(staff).toMatchObject({
      userType: 'staff',
      status: 'active',
      phoneNumber: '+919000000101',
      phoneNumberVerified: true,
      emailVerified: true,
    });
    const credential = await t.client.pool.query(`select 1 from accounts where user_id = $1`, [
      made.id,
    ]);
    expect(credential.rows).toHaveLength(0);
    const assignments = await t.client.db
      .select()
      .from(roleAssignments)
      .where(eq(roleAssignments.userId, made.id));
    expect(assignments).toHaveLength(1);
    expect(assignments[0]).toMatchObject({ scopeType: 'all', effectiveFrom: '2030-01-02' });
    const [candidate] = await t.client.db.select().from(users).where(eq(users.id, candidateId()));
    expect(candidate).toMatchObject({ status: 'disabled', phoneNumber: null });
    expect(
      await t.client.db.select().from(sessions).where(eq(sessions.userId, candidateId())),
    ).toEqual([]);
    const audited = await t.client.db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.orgId, t.orgId), eq(auditLog.entityId, made.id)));
    expect(audited.map((a) => a.action)).toContain('create');
  });

  it('puts the application role back when the work fails', async () => {
    let role = '';
    await withScope(t.client.db, actor(), async (s) => {
      await s.tx
        .transaction(async (inner) => {
          await provisionEmployeeLogin(inner, actor(), {
            ...input('someone@demo.solarhr.test'),
            roleKey: 'no_such_role',
          });
        })
        .catch(() => undefined);
      role = (await s.tx.execute<{ r: string }>(sql`select current_user as r`)).rows[0]!.r;
    });
    expect(role).toBe('solarhr_app');
    // A taken email is refused the same way.
    await expect(
      withScope(t.client.db, actor(), (s) =>
        provisionEmployeeLogin(s.tx, actor(), input(t.email('director'))),
      ),
    ).rejects.toThrow();
  });

  it('is eligible for the first password by phone code with or without a password, and not without a phone', async () => {
    const phone = '+919000000555';
    const noPassword = await provisionStaffUser(t.client.db, actor(), {
      name: 'No Password',
      email: 'nopass@demo.solarhr.test',
      phoneNumber: phone,
    });
    expect(await isPasswordResetEligible(t.client.db, t.orgId, phone)).toBe(true);
    // A staff login with a password stays eligible (the reset that exists today).
    expect(await isPasswordResetEligible(t.client.db, t.orgId, '+919000000007')).toBe(true);
    // A staff login with no phone number has nothing to be reached by.
    await provisionStaffUser(t.client.db, actor(), {
      name: 'No Phone',
      email: 'nophone@demo.solarhr.test',
    });
    expect(await isPasswordResetEligible(t.client.db, t.orgId, '+919000000556')).toBe(false);
    // Candidates, disabled logins and unknown numbers are not eligible.
    expect(await isPasswordResetEligible(t.client.db, t.orgId, '+919000000102')).toBe(false);
    await t.client.db.update(users).set({ status: 'disabled' }).where(eq(users.id, noPassword.id));
    expect(await isPasswordResetEligible(t.client.db, t.orgId, phone)).toBe(false);
  });
});
