import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  accessChanges,
  accounts,
  auditLog,
  employments,
  loginInvitations,
  notificationDeliveries,
  notifications,
  people,
  positions,
  roleAssignments,
  roles,
  sessions,
  twoFactors,
  users,
  calendarFeeds,
} from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../../testing';
import { businessDate, loadActor } from '../../access/actor';
import { withScope, type ScopedSession } from '../../access/scope';
import {
  approveRequest,
  reassignApproval,
  rejectRequest,
  sendBackRequest,
} from '../../approvals/engine';
import { createDelegation } from '../../approvals/delegations';
import { isPasswordResetEligible } from '../auth';
import { createDevOtpSender, createUnavailableOtpSender } from '../otp-sender';
import {
  registerChannelSender,
  resetChannelSenders,
  type OutgoingMessage,
} from '../../notifications/channels';
import {
  acceptInvitation,
  appointFirstAdministrator,
  createInvitation,
  createLoginsFor,
  invitationStatus,
  isAccountGuarded,
  issueRecoveryLink,
  loginState,
  markAccountGuarded,
  proposeAccountAction,
  proposeRoleGrant,
  proposeRoleRemoval,
  sendOwnPhoneCode,
  unmarkAccountGuarded,
  verifyOwnPhone,
  accessRecord,
  eligibleApprovers,
  listAccess,
  listPeopleWithoutLogin,
  listRoles,
  type AccountAction,
} from './index';

/*
 * Users, roles and access administration against a real database: logins for imported people, the
 * one-time invitation, role changes by two people, the first appointment, the account actions with
 * their second user, guards, recovery, and the `users` trigger of migration 0044.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('access administration (database)', () => {
  let t: SeededTestDatabase;
  let seq = 0;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
  }, 300_000);
  afterAll(() => t?.drop());

  const db = () => t.client.db;
  const as = async <R>(userId: string, work: (s: ScopedSession) => Promise<R>): Promise<R> =>
    withScope(db(), await loadActor(db(), { orgId: t.orgId, userId }), work);
  const key = (k: string) => t.userId(k);

  /** An imported person: a record and a current employment, no login. */
  async function person(
    name: string,
    workEmail: string | null,
    options: { phone?: string; ended?: boolean } = {},
  ): Promise<string> {
    seq += 1;
    const [seat] = await db()
      .insert(positions)
      .values({ orgId: t.orgId, code: `ACCESS-TEST-${seq}` })
      .returning({ id: positions.id });
    const [row] = await db()
      .insert(people)
      .values({ orgId: t.orgId, fullName: name, workEmail, phone: options.phone ?? null })
      .returning({ id: people.id });
    await db()
      .insert(employments)
      .values({
        orgId: t.orgId,
        personId: row!.id,
        positionId: seat!.id,
        startDate: '2024-04-01',
        endDate: options.ended ? '2025-01-31' : null,
      });
    return row!.id;
  }

  /** A login made for an imported person, with its password set and its second factor enrolled. */
  async function enrolledLogin(name: string): Promise<string> {
    const personId = await person(
      name,
      `${name.toLowerCase().replace(/\W+/g, '.')}@demo.solarhr.test`,
    );
    const [made] = await as(key('admin'), (s) => createLoginsFor(s, [personId], { invite: true }));
    if (made?.status !== 'created' || !made.invitation?.token) throw new Error('no login made');
    await acceptInvitation(db(), t.orgId, {
      token: made.invitation.token,
      password: 'a-long-enough-password',
    });
    await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, made.userId));
    return made.userId;
  }

  async function rolesOf(userId: string): Promise<string[]> {
    const rows = await db()
      .select({ key: roles.key, to: roleAssignments.effectiveTo })
      .from(roleAssignments)
      .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
      .where(eq(roleAssignments.userId, userId));
    return rows
      .filter((r) => r.to === null)
      .map((r) => r.key)
      .sort();
  }

  async function audited(action: string, userId: string): Promise<number> {
    const rows = await db()
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(and(eq(auditLog.action, action), eq(auditLog.entityId, userId)));
    return rows.length;
  }

  async function told(userId: string): Promise<number> {
    const rows = await db()
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(eq(notifications.userId, userId), eq(notifications.eventKey, 'core.access.changed')),
      );
    return rows.length;
  }

  /** The text of a refusal, with the database's own message (a query error carries it as its cause). */
  async function refusal(work: Promise<unknown>): Promise<string> {
    try {
      await work;
      return 'not refused';
    } catch (error) {
      let text = '';
      for (let cur: unknown = error; cur instanceof Error; cur = (cur as { cause?: unknown }).cause)
        text += `${cur.message}\n`;
      return text;
    }
  }

  async function login(userId: string) {
    const [row] = await db().select().from(users).where(eq(users.id, userId));
    return row!;
  }

  async function addSession(userId: string) {
    await db()
      .insert(sessions)
      .values({
        orgId: t.orgId,
        userId,
        token: `access-test-${userId}-${(seq += 1)}`,
        expiresAt: new Date(Date.now() + 3600_000),
      });
  }

  async function sessionCount(userId: string): Promise<number> {
    return (await db().select().from(sessions).where(eq(sessions.userId, userId))).length;
  }

  it('gives an imported person a login with the employee starter role only, and says why others are skipped', async () => {
    const asha = await person('Asha Access-Import', 'asha.import@demo.solarhr.test', {
      phone: '+919000077001',
    });
    const noEmail = await person('Bala No-Email', null);
    const left = await person('Chitra Has-Left', 'chitra.left@demo.solarhr.test', { ended: true });
    const results = await as(key('admin'), (s) =>
      createLoginsFor(s, [asha, noEmail, left, '00000000-0000-4000-8000-00000000abcd']),
    );
    expect(results.map((r) => (r.status === 'created' ? 'created' : r.reason))).toEqual([
      'created',
      'noWorkEmail',
      'notCurrent',
      'notFound',
    ]);
    const made = results[0]!;
    if (made.status !== 'created') throw new Error('expected a login');
    expect(made.invitation).toBeNull();
    expect(await rolesOf(made.userId)).toEqual(['employee']);
    const user = await login(made.userId);
    expect(user.phoneNumber).toBe('+919000077001');
    expect(user.phoneNumberVerified).toBe(false);
    expect(await isPasswordResetEligible(db(), t.orgId, '+919000077001')).toBe(false);
    const [linked] = await db().select().from(people).where(eq(people.id, asha));
    expect(linked!.userId).toBe(made.userId);
    expect(await audited('access.login_created', made.userId)).toBe(1);
    // A second run skips them: they have a login now.
    const again = await as(key('admin'), (s) => createLoginsFor(s, [asha]));
    expect(again[0]).toMatchObject({ status: 'skipped', reason: 'hasLogin' });
    const states = await as(key('admin'), (s) => loginState(s, [asha, noEmail]));
    expect(states.find((row) => row.personId === asha)).toMatchObject({
      state: 'notInvited',
      hasPassword: false,
      twoFactor: false,
    });
    expect(states.find((row) => row.personId === noEmail)).toMatchObject({ state: 'none' });
  });

  it('refuses logins and invitations to someone without core.user.manage', async () => {
    const personId = await person('Dev Not-Allowed', 'dev.not@demo.solarhr.test');
    await expect(as(key('director'), (s) => createLoginsFor(s, [personId]))).rejects.toMatchObject({
      code: 'errors.core.accessDenied',
    });
    await expect(as(key('employee'), (s) => createLoginsFor(s, [personId]))).rejects.toMatchObject({
      code: 'errors.core.accessDenied',
    });
  });

  it('lets the invitation be used once to set the password; a second use and an expired link are refused', async () => {
    const personId = await person('Esha Invited', 'esha.invited@demo.solarhr.test');
    const [made] = await as(key('hradmin'), (s) =>
      createLoginsFor(s, [personId], { invite: true }),
    );
    if (made?.status !== 'created' || !made.invitation?.token) throw new Error('no invitation');
    const token = made.invitation.token;
    expect(made.invitation.link).toBe(`/staff/invitation#${token}`);
    // Only the hash is stored.
    const stored = await db()
      .select({ hash: loginInvitations.tokenHash, by: loginInvitations.createdBy })
      .from(loginInvitations)
      .where(eq(loginInvitations.userId, made.userId));
    expect(stored).toHaveLength(1);
    expect(stored[0]!.hash).not.toContain(token);
    expect(stored[0]!.by).toBe(key('hradmin'));
    expect((await invitationStatus(db(), t.orgId, token)).state).toBe('valid');

    await addSession(made.userId);
    const result = await acceptInvitation(db(), t.orgId, {
      token,
      password: 'esha-chooses-this-one',
    });
    expect(result.email).toBe('esha.invited@demo.solarhr.test');
    const [credential] = await db()
      .select({ password: accounts.password })
      .from(accounts)
      .where(eq(accounts.userId, made.userId));
    expect(credential?.password).toBeTruthy();
    expect(await sessionCount(made.userId)).toBe(0);
    expect(await audited('access.invitation_used', made.userId)).toBe(1);
    // The second factor is not enrolled: the organisation's rule holds the person at enrolment.
    expect((await login(made.userId)).twoFactorEnabled).toBe(false);

    await expect(
      acceptInvitation(db(), t.orgId, { token, password: 'someone-else-tries-this' }),
    ).rejects.toMatchObject({ code: 'errors.access.invitationUsed' });
    expect((await invitationStatus(db(), t.orgId, token)).state).toBe('used');
    // A login with a password gets no new invitation: that is a recovery.
    await expect(as(key('hradmin'), (s) => createInvitation(s, made.userId))).rejects.toMatchObject(
      {
        code: 'errors.access.hasPassword',
      },
    );

    const lateId = await person('Farah Late', 'farah.late@demo.solarhr.test');
    const [late] = await as(key('hradmin'), (s) => createLoginsFor(s, [lateId]));
    if (late?.status !== 'created') throw new Error('no login');
    const old = await as(key('hradmin'), (s) =>
      createInvitation(s, late.userId, { now: new Date(Date.now() - 73 * 3600_000) }),
    );
    await expect(
      acceptInvitation(db(), t.orgId, { token: old.token!, password: 'too-late-for-this-one' }),
    ).rejects.toMatchObject({ code: 'errors.access.invitationExpired' });
    // A newer invitation cancels the older one, audited.
    const first = await as(key('hradmin'), (s) => createInvitation(s, late.userId));
    const second = await as(key('hradmin'), (s) => createInvitation(s, late.userId));
    expect((await invitationStatus(db(), t.orgId, first.token!)).state).toBe('cancelled');
    expect((await invitationStatus(db(), t.orgId, second.token!)).state).toBe('valid');
    expect(await audited('access.invitation_cancelled', late.userId)).toBeGreaterThanOrEqual(2);
    expect((await invitationStatus(db(), t.orgId, 'not-a-real-token-at-all-000')).state).toBe(
      'invalid',
    );
  });

  it('gives no role beyond the employee role before the person has set a password and a second factor', async () => {
    const personId = await person('Gita Not-Enrolled', 'gita.ne@demo.solarhr.test');
    const [made] = await as(key('admin'), (s) => createLoginsFor(s, [personId]));
    if (made?.status !== 'created') throw new Error('no login');
    await expect(
      as(key('admin'), (s) =>
        proposeRoleGrant(s, {
          userId: made.userId,
          roleKey: 'hr_executive',
          scope: { scopeType: 'all' },
        }),
      ),
    ).rejects.toMatchObject({ code: 'errors.access.notEnrolled' });
    await expect(
      as(key('admin'), (s) => appointFirstAdministrator(s, made.userId)),
    ).rejects.toMatchObject({ code: 'errors.access.notEnrolled' });
  });

  it('needs two different users for a role change, neither of them the person concerned', async () => {
    const harsh = await enrolledLogin('Hari Role-Target');
    await expect(
      as(key('admin'), (s) =>
        proposeRoleGrant(s, {
          userId: key('admin'),
          roleKey: 'payroll',
          scope: { scopeType: 'all' },
        }),
      ),
    ).rejects.toMatchObject({ code: 'errors.access.ownAccess' });
    await expect(
      as(key('hradmin'), (s) =>
        proposeRoleGrant(s, { userId: harsh, roleKey: 'payroll', scope: { scopeType: 'all' } }),
      ),
    ).rejects.toMatchObject({ code: 'errors.core.accessDenied' }); // hr_admin does not hold core.role.manage

    const proposal = await as(key('admin'), (s) =>
      proposeRoleGrant(s, {
        userId: harsh,
        roleKey: 'hr_executive',
        scope: { scopeType: 'department', scopeRef: t.id('department:ENG') },
      }),
    );
    expect(proposal.status).toBe('pending');
    expect(await rolesOf(harsh)).toEqual(['employee']);
    // The proposer, the person concerned and someone who is not eligible cannot approve it.
    for (const [who, code] of [
      [key('admin'), 'errors.approvals.makerChecker'],
      // The person concerned cannot even see the request.
      [harsh, 'errors.core.notFound'],
      [key('hradmin'), 'errors.approvals.notAnApprover'],
    ] as const) {
      await expect(
        as(who, (s) => approveRequest(s, proposal.approvalRequestId!)),
      ).rejects.toMatchObject({ code });
    }
    expect(await rolesOf(harsh)).toEqual(['employee']);
    await as(key('director'), (s) => approveRequest(s, proposal.approvalRequestId!));
    expect(await rolesOf(harsh)).toEqual(['employee', 'hr_executive']);
    const [change] = await db()
      .select()
      .from(accessChanges)
      .where(eq(accessChanges.id, proposal.changeId));
    expect(change).toMatchObject({
      status: 'applied',
      proposedBy: key('admin'),
      decidedBy: key('director'),
      needsSecondUser: true,
    });
    expect(await audited('access.role_grant', harsh)).toBe(1);
    expect(await told(harsh)).toBeGreaterThanOrEqual(1);
  });

  it('lets the first administrator appoint one further administrator alone, once and never again', async () => {
    const second = await enrolledLogin('Indu Second-Admin');
    const third = await enrolledLogin('Jai Third-Admin');
    await expect(
      as(key('hradmin'), (s) => appointFirstAdministrator(s, second)),
    ).rejects.toMatchObject({ code: 'errors.core.accessDenied' });
    const done = await as(key('admin'), (s) => appointFirstAdministrator(s, second));
    expect(await rolesOf(second)).toContain('admin');
    expect(await audited('access.first_appointment', second)).toBe(1);
    const [row] = await db()
      .select()
      .from(accessChanges)
      .where(eq(accessChanges.id, done.changeId));
    expect(row).toMatchObject({
      kind: 'first_appointment',
      status: 'applied',
      needsSecondUser: false,
    });
    // Said in words, for ever: in the audit entry and in both people's history.
    const [entry] = await db()
      .select({ metadata: auditLog.metadata })
      .from(auditLog)
      .where(and(eq(auditLog.action, 'access.first_appointment'), eq(auditLog.entityId, second)));
    expect(JSON.stringify(entry!.metadata)).toContain('Made by one person alone');
    const appointee = await as(key('hradmin'), (s) => accessRecord(s, second));
    expect(appointee.history.find((h) => h.kind === 'first_appointment')?.alone).toBe(true);
    const appointer = await as(key('hradmin'), (s) => accessRecord(s, key('admin')));
    const theirs = appointer.history.find((h) => h.kind === 'first_appointment');
    expect(theirs).toMatchObject({ about: 'Indu Second-Admin' });
    expect(theirs?.alone).toBe(true);
    await expect(
      as(key('admin'), (s) => appointFirstAdministrator(s, third)),
    ).rejects.toMatchObject({
      code: 'errors.access.firstAppointmentDone',
    });
    await expect(as(second, (s) => appointFirstAdministrator(s, third))).rejects.toMatchObject({
      code: 'errors.access.firstAppointmentDone',
    });
    expect(await rolesOf(third)).not.toContain('admin');
  });

  it('lets one administrator remove another with the director approving, refuses it in words with no third person, and never removes the last', async () => {
    // Two administrators now: the seeded one and the one appointed above.
    const [appointed] = await db()
      .select({ userId: accessChanges.targetUserId })
      .from(accessChanges)
      .where(eq(accessChanges.kind, 'first_appointment'));
    const other = appointed!.userId;
    const [assignment] = await db()
      .select({ id: roleAssignments.id })
      .from(roleAssignments)
      .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
      .where(and(eq(roleAssignments.userId, other), eq(roles.key, 'admin')));

    // No director: nobody but the two administrators could approve, so it is refused at once.
    await db()
      .update(users)
      .set({ status: 'disabled' })
      .where(eq(users.id, key('director')));
    await expect(
      as(key('admin'), (s) =>
        proposeRoleRemoval(s, { userId: other, assignmentId: assignment!.id }),
      ),
    ).rejects.toMatchObject({ code: 'errors.access.noSecondUser' });
    await db()
      .update(users)
      .set({ status: 'active' })
      .where(eq(users.id, key('director')));

    const proposal = await as(key('admin'), (s) =>
      proposeRoleRemoval(s, { userId: other, assignmentId: assignment!.id }),
    );
    await addSession(other);
    await as(key('director'), (s) => approveRequest(s, proposal.approvalRequestId!));
    expect(await rolesOf(other)).not.toContain('admin');
    expect(await sessionCount(other)).toBe(0);

    // The seeded administrator is the last one: they cannot be disabled, by anyone.
    await expect(
      as(key('hradmin'), (s) =>
        proposeAccountAction(s, { userId: key('admin'), action: 'disable' }),
      ),
    ).rejects.toMatchObject({ code: 'errors.access.lastAdministrator' });
  });

  it('applies an action on an ordinary login at once, notified and audited', async () => {
    const plain = await enrolledLogin('Kiran Plain-Employee');
    expect(await isAccountGuarded(db(), t.orgId, plain)).toBe(false);
    await addSession(plain);
    const result = await as(key('hradmin'), (s) =>
      proposeAccountAction(s, { userId: plain, action: 'end_sessions' }),
    );
    expect(result.status).toBe('applied');
    expect(await sessionCount(plain)).toBe(0);
    expect(await told(plain)).toBe(1);
    expect(await audited('access.end_sessions', plain)).toBe(1);
    // Nobody acts on their own login.
    await expect(
      as(key('hradmin'), (s) =>
        proposeAccountAction(s, { userId: key('hradmin'), action: 'end_sessions' }),
      ),
    ).rejects.toMatchObject({ code: 'errors.access.ownAccess' });
  });

  it('refuses every action on a sensitive login without its second user, then applies it, notified and audited', async () => {
    const target = key('hrexec');
    expect(await isAccountGuarded(db(), t.orgId, target)).toBe(true);
    // Give the target a second factor so it can be reset.
    await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, target));
    await db()
      .insert(twoFactors)
      .values({ orgId: t.orgId, userId: target, secret: 'test-secret', backupCodes: '[]' });
    const steps: { action: AccountAction; value?: string; check: () => Promise<void> }[] = [
      {
        action: 'change_phone',
        value: '+919000077555',
        check: async () => {
          const u = await login(target);
          expect(u.phoneNumber).toBe('+919000077555');
          expect(u.phoneNumberVerified).toBe(false);
        },
      },
      {
        action: 'change_email',
        value: 'hrexec.new@demo.solarhr.test',
        check: async () => expect((await login(target)).email).toBe('hrexec.new@demo.solarhr.test'),
      },
      {
        action: 'reset_two_factor',
        check: async () => {
          expect((await login(target)).twoFactorEnabled).toBe(false);
          expect(await db().select().from(twoFactors).where(eq(twoFactors.userId, target))).toEqual(
            [],
          );
        },
      },
      {
        action: 'end_sessions',
        check: async () => expect(await sessionCount(target)).toBe(0),
      },
      {
        action: 'disable',
        check: async () => expect((await login(target)).status).toBe('disabled'),
      },
      {
        action: 'enable',
        check: async () => expect((await login(target)).status).toBe('active'),
      },
    ];
    for (const step of steps) {
      await addSession(target);
      const before = await login(target);
      const toldBefore = await told(target);
      const proposal = await as(key('hradmin'), (s) =>
        proposeAccountAction(s, { userId: target, action: step.action, value: step.value ?? null }),
      );
      expect(proposal.status, step.action).toBe('pending');
      // Nothing changed yet.
      const waiting = await login(target);
      expect(
        [waiting.email, waiting.phoneNumber, waiting.status, waiting.twoFactorEnabled],
        step.action,
      ).toEqual([before.email, before.phoneNumber, before.status, before.twoFactorEnabled]);
      // The proposer cannot approve it.
      await expect(
        as(key('hradmin'), (s) => approveRequest(s, proposal.approvalRequestId!)),
      ).rejects.toMatchObject({ code: 'errors.approvals.makerChecker' });
      await as(key('director'), (s) => approveRequest(s, proposal.approvalRequestId!));
      await step.check();
      expect(await told(target), step.action).toBe(toldBefore + 1);
      expect(await audited(`access.${step.action}`, target), step.action).toBe(1);
    }
    // The phone change was told at the number the person had before it.
    const [sms] = await db()
      .select({ to: notificationDeliveries.destination })
      .from(notificationDeliveries)
      .where(
        and(
          eq(notificationDeliveries.userId, target),
          eq(notificationDeliveries.channel, 'sms'),
          eq(notificationDeliveries.eventKey, 'core.access.changed'),
        ),
      )
      .orderBy(notificationDeliveries.createdAt)
      .limit(1);
    expect(sms?.to).toBe('+919000000003');
  });

  it('guards a login a module marks (a committee member) in the service and in the database', async () => {
    const member = await enrolledLogin('Lata Committee-Member');
    expect(await isAccountGuarded(db(), t.orgId, member)).toBe(false);
    await as(key('admin'), (s) =>
      markAccountGuarded(s.tx, s.actor, {
        userId: member,
        source: 'helpdesk.committee',
        sourceRef: 'c1',
      }),
    );
    expect(await isAccountGuarded(db(), t.orgId, member)).toBe(true);
    const proposal = await as(key('hradmin'), (s) =>
      proposeAccountAction(s, { userId: member, action: 'change_phone', value: '+919000077666' }),
    );
    expect(proposal.status).toBe('pending');
    // The database refuses the same change made directly by application code.
    expect(
      await refusal(
        as(key('hradmin'), (s) =>
          s.tx.execute(sql`update users set phone_number = '+919000077667' where id = ${member}`),
        ),
      ),
    ).toMatch(/second user/);
    expect(
      await refusal(
        as(key('hradmin'), (s) =>
          s.tx.execute(sql`update users set status = 'disabled' where id = ${member}`),
        ),
      ),
    ).toMatch(/second user/);
    expect((await login(member)).phoneNumber).toBeNull();
    await as(key('admin'), (s) =>
      unmarkAccountGuarded(s.tx, s.actor, {
        userId: member,
        source: 'helpdesk.committee',
        sourceRef: 'c1',
      }),
    );
    expect(await isAccountGuarded(db(), t.orgId, member)).toBe(false);
  });

  it('never lets the changer of a phone number reset that person’s password with it', async () => {
    const victim = key('employee');
    expect(await isPasswordResetEligible(db(), t.orgId, '+919000000008')).toBe(true);
    const result = await as(key('hradmin'), (s) =>
      proposeAccountAction(s, { userId: victim, action: 'change_phone', value: '+919000077888' }),
    );
    expect(result.status).toBe('applied');
    expect((await login(victim)).phoneNumberVerified).toBe(false);
    expect(await isPasswordResetEligible(db(), t.orgId, '+919000077888')).toBe(false);
    // Application code cannot mark a number verified, or turn a second factor on, or change its own.
    expect(
      await refusal(
        as(key('hradmin'), (s) =>
          s.tx.execute(sql`update users set phone_number_verified = true where id = ${victim}`),
        ),
      ),
    ).toMatch(/verified only by its owner/);
    expect(
      await refusal(
        as(key('hradmin'), (s) =>
          s.tx.execute(sql`update users set two_factor_enabled = true where id = ${victim}`),
        ),
      ),
    ).toMatch(/enrolled only by its owner/);
    expect(
      await refusal(
        as(victim, (s) =>
          s.tx.execute(sql`update users set email = 'x@demo.solarhr.test' where id = ${victim}`),
        ),
      ),
    ).toMatch(/their own access/);
  });

  it('recovers a lost password with two users and shows its link once, to the approver only', async () => {
    const lost = await enrolledLogin('Manoj Lost-Password');
    await addSession(lost);
    const proposal = await as(key('hradmin'), (s) =>
      proposeAccountAction(s, { userId: lost, action: 'recover' }),
    );
    expect(proposal.status).toBe('pending'); // always, whatever the person's roles
    await as(key('director'), (s) => approveRequest(s, proposal.approvalRequestId!));
    const [credential] = await db()
      .select({ password: accounts.password })
      .from(accounts)
      .where(eq(accounts.userId, lost));
    expect(credential?.password).toBeNull();
    expect(await sessionCount(lost)).toBe(0);
    // Only the second factor stays: nothing else is reset.
    expect((await login(lost)).twoFactorEnabled).toBe(true);
    expect(await told(lost)).toBeGreaterThanOrEqual(1);
    await expect(
      as(key('hradmin'), (s) => issueRecoveryLink(s, proposal.changeId)),
    ).rejects.toMatchObject({
      code: 'errors.access.notTheApprover',
    });
    // The proposer cannot make themselves a link another way: an invitation for a recovered login is refused.
    await expect(as(key('hradmin'), (s) => createInvitation(s, lost))).rejects.toMatchObject({
      code: 'errors.access.hasPassword',
    });
    const link = await as(key('director'), (s) => issueRecoveryLink(s, proposal.changeId));
    await expect(
      as(key('director'), (s) => issueRecoveryLink(s, proposal.changeId)),
    ).rejects.toMatchObject({
      code: 'errors.access.linkAlreadyShown',
    });
    await acceptInvitation(db(), t.orgId, { token: link.token!, password: 'manoj-new-password-1' });
    expect(await audited('access.recover', lost)).toBe(1);
  });
  it('never invites a guarded login: it is recovered by two users instead', async () => {
    const personId = await person('Om Guarded-Invite', 'om.guarded@demo.solarhr.test');
    const [made] = await as(key('admin'), (s) => createLoginsFor(s, [personId]));
    if (made?.status !== 'created') throw new Error('no login');
    await as(key('admin'), (s) =>
      markAccountGuarded(s.tx, s.actor, { userId: made.userId, source: 'helpdesk.committee' }),
    );
    await expect(as(key('hradmin'), (s) => createInvitation(s, made.userId))).rejects.toMatchObject(
      {
        code: 'errors.access.guardedInvite',
      },
    );
    const recovery = await as(key('hradmin'), (s) =>
      proposeAccountAction(s, { userId: made.userId, action: 'recover' }),
    );
    expect(recovery.status).toBe('pending');
  });

  it('checks a role grant again when it is approved, and never sends a change back', async () => {
    const target = await enrolledLogin('Priya Recheck-Grant');
    const grant = await as(key('admin'), (s) =>
      proposeRoleGrant(s, { userId: target, roleKey: 'payroll', scope: { scopeType: 'all' } }),
    );
    // While it waited, the person's second factor was reset: the grant is refused at approval.
    await db().update(users).set({ twoFactorEnabled: false }).where(eq(users.id, target));
    await expect(
      as(key('director'), (s) => approveRequest(s, grant.approvalRequestId!)),
    ).rejects.toMatchObject({ code: 'errors.access.notEnrolled' });
    expect(await rolesOf(target)).toEqual(['employee']);
    await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, target));

    // Never sent back (there is nothing to resubmit): it is rejected with the reason instead.
    await expect(
      as(key('director'), (s) =>
        sendBackRequest(s, grant.approvalRequestId!, { comment: 'Asked the wrong role' }),
      ),
    ).rejects.toMatchObject({ code: 'errors.access.noSendBack' });
    await as(key('director'), (s) =>
      rejectRequest(s, grant.approvalRequestId!, { comment: 'Asked the wrong role' }),
    );
    const [closed] = await db()
      .select()
      .from(accessChanges)
      .where(eq(accessChanges.id, grant.changeId));
    expect(closed!.status).toBe('rejected');
    // A new proposal for the same role is not blocked by the closed one.
    const again = await as(key('admin'), (s) =>
      proposeRoleGrant(s, { userId: target, roleKey: 'payroll', scope: { scopeType: 'all' } }),
    );
    expect(again.status).toBe('pending');
  });
  it('reads the access list, a person’s access and the roles table', async () => {
    const roleRows = await as(key('director'), (s) => listRoles(s));
    const byKey = new Map(roleRows.map((role) => [role.key, role]));
    expect(byKey.get('admin')).toMatchObject({ sensitive: true });
    expect(byKey.get('admin')!.holders).toBeGreaterThanOrEqual(1);
    expect(byKey.get('director')).toMatchObject({ sensitive: true, holders: 1 });
    expect(byKey.get('employee')).toMatchObject({ sensitive: false });
    const list = await as(key('admin'), (s) => listAccess(s));
    const hrexec = list.find((row) => row.userId === key('hrexec'));
    expect(hrexec).toMatchObject({ state: 'active', guarded: true });
    expect(hrexec!.roles.map((r) => r.roleKey)).toContain('hr_executive');
    const record = await as(key('hradmin'), (s) => accessRecord(s, key('employee')));
    expect(record).toMatchObject({ guarded: false, hasPassword: true, own: false });
    expect(record.phone).toMatch(/^•••• \d{4}$/);
    expect(record.history.length).toBeGreaterThan(0);
    const waiting = await as(key('hradmin'), (s) => listPeopleWithoutLogin(s));
    expect(waiting.every((row) => row.fullName !== 'Asha Access-Import')).toBe(true);
    await expect(as(key('employee'), (s) => listAccess(s))).rejects.toMatchObject({
      code: 'errors.core.accessDenied',
    });
  });
  it('refuses a sensitive role written directly by application code; the starter role stays free', async () => {
    const roleId = async (roleKey: string) => {
      const [row] = await db()
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.orgId, t.orgId), eq(roles.key, roleKey)));
      return row!.id;
    };
    const plain = await enrolledLogin('Ravi Direct-Insert');
    const adminRole = await roleId('admin');
    const row = (role: string) => ({
      orgId: t.orgId,
      userId: plain,
      roleId: role,
      scopeType: 'all' as const,
      effectiveFrom: '2026-01-01',
    });
    // Even someone who holds every core permission cannot write it directly.
    expect(
      await refusal(as(key('admin'), (s) => s.tx.insert(roleAssignments).values(row(adminRole)))),
    ).toMatch(/sensitive role/);
    // Naming a change that is not an approved one for this role and person does not help.
    expect(
      await refusal(
        as(key('admin'), async (s) => {
          await s.tx.execute(
            sql`select set_config('solarhr.access_change', '00000000-0000-4000-8000-00000000dead', true)`,
          );
          await s.tx.insert(roleAssignments).values(row(adminRole));
        }),
      ),
    ).toMatch(/sensitive role/);
    const executiveRole = await roleId('hr_executive');
    expect(
      await refusal(
        as(key('hradmin'), (s) => s.tx.insert(roleAssignments).values(row(executiveRole))),
      ),
    ).toMatch(/sensitive role/);
    // Ending or removing someone's sensitive role directly is refused too.
    expect(
      await refusal(
        as(key('hradmin'), (s) =>
          s.tx.execute(
            sql`update role_assignments set effective_to = '2026-01-01' where user_id = ${key('director')}`,
          ),
        ),
      ),
    ).toMatch(/sensitive role/);
    expect(
      await refusal(
        as(key('hradmin'), (s) =>
          s.tx.execute(sql`delete from role_assignments where user_id = ${key('hrexec')}`),
        ),
      ),
    ).toMatch(/sensitive role/);
    expect(await rolesOf(plain)).toEqual(['employee']);
    // The employee starter role is free.
    await as(key('hradmin'), async (s) =>
      s.tx.insert(roleAssignments).values(row(await roleId('employee'))),
    );
  });

  it('shows a recovery link only to a still-eligible approver, for the newest recovery, within 72 hours', async () => {
    const lost = await enrolledLogin('Sara Late-Recovery');
    const recover = async (approver: string) => {
      const proposal = await as(key('hradmin'), (s) =>
        proposeAccountAction(s, { userId: lost, action: 'recover' }),
      );
      await as(approver, (s) => approveRequest(s, proposal.approvalRequestId!));
      return proposal.changeId;
    };
    const first = await recover(key('director'));
    await expect(
      as(key('director'), (s) =>
        issueRecoveryLink(s, first, { now: new Date(Date.now() + 73 * 3600_000) }),
      ),
    ).rejects.toMatchObject({ code: 'errors.access.recoveryLapsed' });
    const second = await recover(key('admin'));
    await expect(as(key('director'), (s) => issueRecoveryLink(s, first))).rejects.toMatchObject({
      code: 'errors.access.recoveryNotNewest',
    });
    // An approver who may no longer approve access changes gets no link, even for their own approval.
    const third = await recover(key('director'));
    await db()
      .update(users)
      .set({ status: 'disabled' })
      .where(eq(users.id, key('director')));
    try {
      await expect(as(key('director'), (s) => issueRecoveryLink(s, third))).rejects.toMatchObject({
        code: 'errors.access.notEligible',
      });
    } finally {
      await db()
        .update(users)
        .set({ status: 'active' })
        .where(eq(users.id, key('director')));
    }
    await expect(as(key('admin'), (s) => issueRecoveryLink(s, second))).rejects.toMatchObject({
      code: 'errors.access.recoveryNotNewest',
    });
    expect((await as(key('director'), (s) => issueRecoveryLink(s, third))).token).toBeTruthy();
  });

  it('never e-mails a recovery link, and a second-factor reset after a contact change needs a second user', async () => {
    const lost = await enrolledLogin('Tara Mailed-Recovery');
    const plain = await enrolledLogin('Uma Contact-Changed');
    const sent: OutgoingMessage[] = [];
    registerChannelSender({
      channel: 'email',
      send: async (message) => {
        sent.push(message);
        return { providerMessageId: `test-${sent.length}` };
      },
    });
    try {
      const proposal = await as(key('hradmin'), (s) =>
        proposeAccountAction(s, { userId: lost, action: 'recover' }),
      );
      await as(key('director'), (s) => approveRequest(s, proposal.approvalRequestId!));
      const link = await as(key('director'), (s) =>
        issueRecoveryLink(s, proposal.changeId, { appUrl: 'https://hr.example.test' }),
      );
      expect(link.sentTo).toBeNull();
      expect(link.token).toBeTruthy();
      expect(sent.filter((m) => m.body.includes('/staff/invitation'))).toEqual([]);
    } finally {
      resetChannelSenders();
    }
    // One person changes the address (alone: an ordinary login), then asks to reset the factor.
    const changed = await as(key('hradmin'), (s) =>
      proposeAccountAction(s, {
        userId: plain,
        action: 'change_email',
        value: 'uma.changed@demo.solarhr.test',
      }),
    );
    expect(changed.status).toBe('applied');
    const reset = await as(key('hradmin'), (s) =>
      proposeAccountAction(s, { userId: plain, action: 'reset_two_factor' }),
    );
    expect(reset.status).toBe('pending');
    expect(
      await refusal(
        as(key('hradmin'), (s) =>
          s.tx.execute(sql`update users set two_factor_enabled = false where id = ${plain}`),
        ),
      ),
    ).toMatch(/second user/);
    expect((await login(plain)).twoFactorEnabled).toBe(true);
  });

  it('keeps an invitation and hands back its link when the e-mail cannot be sent', async () => {
    const personId = await person('Vani Mail-Down', 'vani.mail-down@demo.solarhr.test');
    const [made] = await as(key('hradmin'), (s) => createLoginsFor(s, [personId]));
    if (made?.status !== 'created') throw new Error('no login');
    registerChannelSender({
      channel: 'email',
      send: async () => {
        throw new Error('mail server away');
      },
    });
    try {
      const issued = await as(key('hradmin'), (s) =>
        createInvitation(s, made.userId, { appUrl: 'https://hr.example.test' }),
      );
      expect(issued).toMatchObject({ sentTo: null, sendFailed: true });
      expect(issued.link).toContain(issued.token!);
      expect((await invitationStatus(db(), t.orgId, issued.token!)).state).toBe('valid');
    } finally {
      resetChannelSenders();
    }
  });

  it('ends a calendar address with every act that ends the person’s sessions', async () => {
    const who = await enrolledLogin('Wasim Feed-Holder');
    const turnOn = () =>
      db()
        .insert(calendarFeeds)
        .values({ orgId: t.orgId, userId: who, tokenHash: randomUUID(), issuedAt: new Date() })
        .onConflictDoUpdate({
          target: [calendarFeeds.orgId, calendarFeeds.userId],
          set: { endedAt: null, endedBy: null },
        });
    const steps = [
      { action: 'end_sessions', value: null },
      { action: 'reset_two_factor', value: null },
      { action: 'change_email', value: 'wasim.changed@demo.solarhr.test' },
      { action: 'disable', value: null },
    ] as const;
    for (const step of steps) {
      await turnOn();
      const result = await as(key('hradmin'), (s) =>
        proposeAccountAction(s, { userId: who, ...step }),
      );
      expect(result.status, step.action).toBe('applied');
      const [feed] = await db().select().from(calendarFeeds).where(eq(calendarFeeds.userId, who));
      expect(feed!.endedBy, step.action).toBe(step.action);
      expect(feed!.endedAt, step.action).toBeTruthy();
    }
    expect(await audited('calendar.feed.off', who)).toBe(steps.length);
  });

  it('ends a calendar address on recovery, an accepted invitation, a new number and a role removed', async () => {
    const who = await enrolledLogin('Yusuf Feed-Recovered');
    const feed = async () =>
      (await db().select().from(calendarFeeds).where(eq(calendarFeeds.userId, who)))[0]!;
    const turnOn = () =>
      db()
        .insert(calendarFeeds)
        .values({ orgId: t.orgId, userId: who, tokenHash: randomUUID(), issuedAt: new Date() })
        .onConflictDoUpdate({
          target: [calendarFeeds.orgId, calendarFeeds.userId],
          set: { issuedAt: new Date(), endedAt: null, endedBy: null },
        });
    const decided = async (proposal: { status: string; approvalRequestId?: string | null }) => {
      if (proposal.status === 'pending') {
        await as(key('director'), (s) => approveRequest(s, proposal.approvalRequestId!));
      }
    };

    await turnOn();
    await decided(
      await as(key('hradmin'), (s) =>
        proposeAccountAction(s, {
          userId: who,
          action: 'change_phone',
          value: '+919000077999',
        }),
      ),
    );
    expect((await feed()).endedBy).toBe('change_phone');

    const [assignment] = await db()
      .insert(roleAssignments)
      .values({
        orgId: t.orgId,
        userId: who,
        roleId: t.id('role:interviewer'),
        scopeType: 'all',
        effectiveFrom: '2024-04-01',
      })
      .returning({ id: roleAssignments.id });
    await turnOn();
    await decided(
      await as(key('hradmin'), (s) =>
        proposeRoleRemoval(s, { userId: who, assignmentId: assignment!.id }),
      ),
    );
    expect((await feed()).endedBy).toBe('role_remove');

    await turnOn();
    const recovery = await as(key('hradmin'), (s) =>
      proposeAccountAction(s, { userId: who, action: 'recover' }),
    );
    await decided(recovery);
    expect((await feed()).endedBy).toBe('recover');

    // Turned on again before the recovery link is used: using it ends it too.
    await turnOn();
    const link = await as(key('director'), (s) => issueRecoveryLink(s, recovery.changeId));
    await acceptInvitation(db(), t.orgId, {
      token: link.token!,
      password: 'yusuf-new-password-1',
    });
    expect((await feed()).endedBy).toBe('password_set');
  });

  it('lets application code change neither roles nor what they may do', async () => {
    for (const statement of [
      sql`delete from role_permissions where role_id = ${t.id('role:hr_admin')}`,
      sql`insert into role_permissions (org_id, role_id, permission) values (${t.orgId}, ${t.id('role:employee')}, '*')`,
      sql`update roles set key = 'not_admin' where id = ${t.id('role:admin')}`,
    ]) {
      expect(await refusal(as(key('admin'), (s) => s.tx.execute(statement)))).toMatch(
        /permission denied/,
      );
    }
  });

  it('counts a director as an approver only at the scope of the whole organisation', async () => {
    const narrow = await enrolledLogin('Vani Department-Director');
    await db()
      .insert(roleAssignments)
      .values({
        orgId: t.orgId,
        userId: narrow,
        roleId: t.id('role:director'),
        scopeType: 'department',
        scopeRef: t.id('department:ENG'),
        effectiveFrom: '2024-04-01',
      });
    const approvers = await eligibleApprovers(db(), t.orgId, businessDate('Asia/Kolkata'), []);
    expect(approvers).toContain(key('director'));
    expect(approvers).not.toContain(narrow);
  });

  it('lets a person verify their own number with a code, and only then reset by phone', async () => {
    const me = await enrolledLogin('Wasim Own-Phone');
    const phone = '+919000077999';
    await as(key('hradmin'), (s) =>
      proposeAccountAction(s, { userId: me, action: 'change_phone', value: phone }),
    );
    expect(await isPasswordResetEligible(db(), t.orgId, phone)).toBe(false);
    await expect(
      as(me, (s) => sendOwnPhoneCode(s, { sender: createUnavailableOtpSender() })),
    ).rejects.toMatchObject({ code: 'errors.access.smsNotSetUp' });
    const sender = createDevOtpSender({ log: false });
    expect(await as(me, (s) => sendOwnPhoneCode(s, { sender }))).toEqual({ sentTo: '•••• 7999' });
    const code = sender.latestCode(phone)!;
    const wrong = code === '000000' ? '111111' : '000000';
    expect(await as(me, (s) => verifyOwnPhone(s, wrong))).toEqual({
      verified: false,
      error: 'errors.access.badCode',
    });
    expect(await as(me, (s) => verifyOwnPhone(s, code))).toEqual({ verified: true });
    expect(await isPasswordResetEligible(db(), t.orgId, phone)).toBe(true);
    // Not before the second factor is enrolled.
    const notYet = await enrolledLogin('Xena Not-Enrolled-Phone');
    await db().update(users).set({ twoFactorEnabled: false }).where(eq(users.id, notYet));
    await expect(as(notYet, (s) => sendOwnPhoneCode(s, { sender }))).rejects.toMatchObject({
      code: 'errors.access.twoFactorFirst',
    });
  });

  it('lets only one of two uses of one invitation at the same moment through', async () => {
    const personId = await person('Zara Two-Tabs', 'zara.tabs@demo.solarhr.test');
    const [made] = await as(key('admin'), (s) => createLoginsFor(s, [personId], { invite: true }));
    if (made?.status !== 'created' || !made.invitation?.token) throw new Error('no invitation');
    const token = made.invitation.token;
    const results = await Promise.allSettled([
      acceptInvitation(db(), t.orgId, { token, password: 'the first tab chose this' }),
      acceptInvitation(db(), t.orgId, { token, password: 'the second tab chose that' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(
      (results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason,
    ).toMatchObject({ code: 'errors.access.invitationUsed' });
  });

  it('lets neither a delegate nor a reassigned approver approve unless they may approve access changes', async () => {
    const target = await enrolledLogin('Yash Delegated-Change');
    const today = businessDate('Asia/Kolkata');
    await as(key('director'), (s) =>
      createDelegation(s, { delegateId: key('hrexec'), startsOn: today, endsOn: today }),
    );
    const proposal = await as(key('admin'), (s) =>
      proposeRoleGrant(s, { userId: target, roleKey: 'payroll', scope: { scopeType: 'all' } }),
    );
    await expect(
      as(key('hrexec'), (s) => approveRequest(s, proposal.approvalRequestId!)),
    ).rejects.toMatchObject({ code: 'errors.access.notEligible' });
    await as(key('hradmin'), (s) =>
      reassignApproval(s, { requestId: proposal.approvalRequestId!, toUserId: key('payroll') }),
    );
    await expect(
      as(key('payroll'), (s) => approveRequest(s, proposal.approvalRequestId!)),
    ).rejects.toMatchObject({ code: 'errors.access.notEligible' });
    expect(await rolesOf(target)).toEqual(['employee']);
  });

  it('lets only one of two administrator removals approved at the same moment through', async () => {
    const other = await enrolledLogin('Qadir Race-Admin');
    const grant = await as(key('admin'), (s) =>
      proposeRoleGrant(s, { userId: other, roleKey: 'admin', scope: { scopeType: 'all' } }),
    );
    await as(key('director'), (s) => approveRequest(s, grant.approvalRequestId!));
    const adminAssignment = async (userId: string) => {
      const [row] = await db()
        .select({ id: roleAssignments.id })
        .from(roleAssignments)
        .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
        .where(
          and(
            eq(roleAssignments.userId, userId),
            eq(roles.key, 'admin'),
            sql`${roleAssignments.effectiveTo} is null`,
          ),
        );
      return row!.id;
    };
    // Each administrator proposes removing the other; the director approves both at once.
    const first = await as(key('admin'), async (s) =>
      proposeRoleRemoval(s, { userId: other, assignmentId: await adminAssignment(other) }),
    );
    const second = await as(other, async (s) =>
      proposeRoleRemoval(s, {
        userId: key('admin'),
        assignmentId: await adminAssignment(key('admin')),
      }),
    );
    const results = await Promise.allSettled([
      as(key('director'), (s) => approveRequest(s, first.approvalRequestId!)),
      as(key('director'), (s) => approveRequest(s, second.approvalRequestId!)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ code: 'errors.access.lastAdministrator' });
    const remaining = await db()
      .select({ userId: roleAssignments.userId })
      .from(roleAssignments)
      .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
      .innerJoin(users, eq(users.id, roleAssignments.userId))
      .where(
        and(
          eq(roles.key, 'admin'),
          eq(users.status, 'active'),
          sql`(${roleAssignments.effectiveTo} is null or ${roleAssignments.effectiveTo} >= ${businessDate('Asia/Kolkata')}::date)`,
        ),
      );
    expect(remaining).toHaveLength(1);
  });
});
