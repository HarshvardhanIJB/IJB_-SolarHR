import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  accounts,
  auditLog,
  calendarFeeds,
  calendarFeedSettings,
  roleAssignments,
  sessions,
  users,
  verifications,
} from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  TEST_PASSWORD,
  type SeededTestDatabase,
} from '../testing';
import { withScope } from '../access/scope';
import {
  calendarFeedStatus,
  findCalendarFeed,
  hashCalendarToken,
} from '../notifications/calendar-feed';
import { systemActor } from '../access/actor';
import { createFieldCipher, keyringFromString } from '../crypto/field-cipher';
import { getFieldCipher } from '../crypto/sensitive';
import { createAuth, type Auth, type SignInPolicy } from './auth';
import { createOtpHasher } from './otp-hash';
import { provisionStaffUser } from './provision';
import { createDevOtpSender, type DevOtpSender } from './otp-sender';

const BASE = 'http://localhost:3000';
const gate = await databaseTestGate();

const json = (value: unknown) =>
  JSON.stringify(value, (_key, inner: unknown) =>
    typeof inner === 'bigint' ? inner.toString() : inner,
  );

/** True when a response set a non-empty session cookie. */
const hasSession = (cookie: string) => /solarhr\.session_token=[^;\s]+/.test(cookie);

let ipCounter = 0;
/** Each test uses fresh client IPs so per-IP limits do not leak between tests. */
const nextIp = () => `10.0.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

describe.skipIf(!gate.available)('auth (database)', () => {
  let t: SeededTestDatabase;
  let auth: Auth;
  let sender: DevOtpSender;
  let policyDecision: Awaited<ReturnType<SignInPolicy['check']>> = { allow: true };

  async function call(path: string, body: unknown, options: { ip?: string; cookie?: string } = {}) {
    const headers = new Headers({
      'content-type': 'application/json',
      origin: BASE,
      'x-forwarded-for': options.ip ?? nextIp(),
    });
    if (options.cookie) headers.set('cookie', options.cookie);
    const response = await auth.handler(
      new Request(`${BASE}/api/auth${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      }),
    );
    const text = await response.text();
    return {
      status: response.status,
      text,
      json: (text ? JSON.parse(text) : null) as Record<string, unknown> | null,
      cookie: response.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; '),
    };
  }

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    sender = createDevOtpSender({ log: false });
    auth = createAuth({
      db: t.client.db,
      orgId: t.orgId,
      baseURL: BASE,
      secret: 'test-secret-test-secret-test-secret-123',
      production: false,
      otpSender: sender,
      cipher: getFieldCipher(),
      signInPolicy: { check: async () => policyDecision },
    });
  });
  afterAll(() => t?.drop());
  beforeEach(() => {
    sender.clear();
    policyDecision = { allow: true };
  });

  it('signs a candidate up by phone OTP without exposing the code', async () => {
    const phone = '+919000000201';
    const sent = await call('/phone-number/send-otp', { phoneNumber: phone });
    expect(sent.status).toBe(200);
    const code = sender.latestCode(phone)!;
    expect(code).toMatch(/^\d{6}$/);
    expect(sent.text).not.toContain(code);

    // Stored hashed: neither the phone number nor the code appear in the identifier.
    const [stored] = await t.client.db.select().from(verifications);
    expect(stored!.orgId).toBe(t.orgId);
    expect(stored!.identifier).not.toContain(phone);

    const verified = await call('/phone-number/verify', { phoneNumber: phone, code });
    expect(verified.status).toBe(200);
    expect(hasSession(verified.cookie)).toBe(true);

    const [user] = await t.client.db.select().from(users).where(eq(users.phoneNumber, phone));
    expect(user).toMatchObject({
      orgId: t.orgId,
      userType: 'candidate',
      phoneNumberVerified: true,
    });
    const assignments = await t.client.db
      .select()
      .from(roleAssignments)
      .where(eq(roleAssignments.userId, user!.id));
    expect(assignments).toMatchObject([{ scopeType: 'self', roleId: t.id('role:candidate') }]);
    const signIns = await t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'auth.sign_in'));
    expect(signIns.some((entry) => entry.actorUserId === user!.id)).toBe(true);
    // The OTP is single-use.
    expect((await call('/phone-number/verify', { phoneNumber: phone, code })).status).toBe(400);
  });

  it('rejects an expired OTP', async () => {
    const phone = '+919000000202';
    await call('/phone-number/send-otp', { phoneNumber: phone });
    const code = sender.latestCode(phone)!;
    await t.client.db.execute(
      sql`update verifications set expires_at = now() - interval '1 second'`,
    );
    const result = await call('/phone-number/verify', { phoneNumber: phone, code });
    expect(result.status).toBe(400);
    expect(result.json?.code).toBe('OTP_EXPIRED');
  });

  it('locks an OTP after too many wrong attempts', async () => {
    const phone = '+919000000203';
    await call('/phone-number/send-otp', { phoneNumber: phone });
    const code = sender.latestCode(phone)!;
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 3; i++) {
      expect((await call('/phone-number/verify', { phoneNumber: phone, code: wrong })).status).toBe(
        400,
      );
    }
    const locked = await call('/phone-number/verify', { phoneNumber: phone, code });
    expect(locked.status).toBe(403);
    expect(locked.json?.code).toBe('TOO_MANY_ATTEMPTS');
    expect(hasSession(locked.cookie)).toBe(false);
  });

  it('stores only a keyed hash of the OTP, so the row does not reveal the code', async () => {
    const phone = '+919000000204';
    await call('/phone-number/send-otp', { phoneNumber: phone });
    const code = sender.latestCode(phone)!;
    const rows = await t.client.db.select().from(verifications);
    const row = rows.find((candidate) => candidate.value.startsWith('h1.'))!;
    expect(row).toBeDefined();
    expect(rows.every((candidate) => !candidate.value.startsWith(`${code}:`))).toBe(true);
    expect(row.value).toMatch(/^h1\.[A-Za-z0-9_-]{43}:0$/);
    expect(row.value).not.toContain(code);
    expect(row.identifier).not.toContain(phone);

    // Without the server key, no guess can be checked against the row: an unkeyed hash of the
    // right code, or the same HMAC under another key, does not match what is stored.
    const stored = row.value.slice(3, row.value.lastIndexOf(':'));
    const unkeyed = createHash('sha256').update(`${row.identifier}|${code}`).digest('base64url');
    expect(stored).not.toBe(unkeyed);
    const otherKey = createOtpHasher(
      createFieldCipher({
        keys: keyringFromString(`x:${randomBytes(32).toString('base64')}`),
        blindIndexKey: randomBytes(32),
      }),
      t.orgId,
    );
    expect(stored).not.toBe(otherKey.hash(row.identifier, code));
    // With the key, only the right code matches (constant-time compare in the verifier).
    const serverKey = createOtpHasher(getFieldCipher(), t.orgId);
    expect(stored).toBe(serverKey.hash(row.identifier, code));

    // Copying the stored value back as a "code" does not work either.
    const replay = await call('/phone-number/verify', { phoneNumber: phone, code: stored });
    expect(replay.status).toBe(400);
    const verified = await call('/phone-number/verify', { phoneNumber: phone, code });
    expect(verified.status).toBe(200);
  });

  it('resets a password with a phone OTP (hashed the same way)', async () => {
    const phone = '+919000000007'; // seeded director
    expect(
      (await call('/phone-number/request-password-reset', { phoneNumber: phone })).status,
    ).toBe(200);
    const code = sender.latestCode(phone)!;
    const resetRows = await t.client.db.select().from(verifications);
    expect(resetRows.some((row) => row.value.startsWith(`${code}:`))).toBe(false);
    const newPassword = 'a-brand-new-password-123';
    const wrong = await call('/phone-number/reset-password', {
      phoneNumber: phone,
      otp: code === '000000' ? '111111' : '000000',
      newPassword,
    });
    expect(wrong.status).toBe(400);
    const reset = await call('/phone-number/reset-password', {
      phoneNumber: phone,
      otp: code,
      newPassword,
    });
    expect(reset.status).toBe(200);
    const again = await call('/phone-number/reset-password', {
      phoneNumber: phone,
      otp: code,
      newPassword,
    });
    expect(again.status).toBe(400); // single use
    const signIn = await call('/sign-in/phone-number', {
      phoneNumber: phone,
      password: newPassword,
    });
    expect(signIn.status).toBe(200);
  });

  it('revokes every existing session and audits a password reset', async () => {
    const email = t.email('payroll');
    const phone = '+919000000006'; // seeded payroll
    const sessionValid = async (cookie: string) =>
      Boolean(await auth.api.getSession({ headers: new Headers({ cookie }) }));

    const first = await call('/sign-in/email', { email, password: TEST_PASSWORD });
    const second = await call('/sign-in/phone-number', {
      phoneNumber: phone,
      password: TEST_PASSWORD,
    });
    expect(hasSession(first.cookie) && hasSession(second.cookie)).toBe(true);
    expect(await sessionValid(first.cookie)).toBe(true);
    expect(await sessionValid(second.cookie)).toBe(true);

    await call('/phone-number/request-password-reset', { phoneNumber: phone });
    const code = sender.latestCode(phone)!;
    const newPassword = 'payroll-new-password-456';
    const reset = await call('/phone-number/reset-password', {
      phoneNumber: phone,
      otp: code,
      newPassword,
    });
    expect(reset.status).toBe(200);

    expect(await sessionValid(first.cookie)).toBe(false);
    expect(await sessionValid(second.cookie)).toBe(false);
    const remaining = await t.client.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, t.userId('payroll')));
    expect(remaining).toEqual([]);

    expect((await call('/sign-in/email', { email, password: TEST_PASSWORD })).status).toBe(401);
    expect((await call('/sign-in/email', { email, password: newPassword })).status).toBe(200);

    const [entry] = await t.client.db
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.action, 'auth.password_reset'), eq(auditLog.entityId, t.userId('payroll'))),
      );
    expect(entry).toMatchObject({
      actorUserId: t.userId('payroll'),
      entityType: 'core.user',
      entityId: t.userId('payroll'),
    });
    expect(json(entry)).not.toContain(newPassword);
  });

  it('lets a new employee set the first password with the phone code, then sign in', async () => {
    const phone = '+919000000601';
    const email = 'first.password@demo.solarhr.test';
    await provisionStaffUser(t.client.db, systemActor(t.orgId), {
      name: 'First Password',
      email,
      phoneNumber: phone,
    });
    expect(
      (await call('/phone-number/request-password-reset', { phoneNumber: phone })).status,
    ).toBe(200);
    const code = sender.latestCode(phone)!;
    expect(code).toBeTruthy();
    const password = 'my-first-password-456';
    const reset = await call('/phone-number/reset-password', {
      phoneNumber: phone,
      otp: code,
      newPassword: password,
    });
    expect(reset.status).toBe(200);
    const signIn = await call('/sign-in/email', { email, password });
    expect(signIn.status).toBe(200);
  });

  it('does not let a candidate (or an unknown number) create a password by reset', async () => {
    const candidatePhone = '+919000000101'; // seeded candidate, OTP-only
    const unknownPhone = '+919000000999';
    const candidateRequest = await call('/phone-number/request-password-reset', {
      phoneNumber: candidatePhone,
    });
    const unknownRequest = await call('/phone-number/request-password-reset', {
      phoneNumber: unknownPhone,
    });
    // Same answer as for a number nobody owns, and no code is sent or stored for either.
    expect({ status: candidateRequest.status, body: candidateRequest.json }).toEqual({
      status: unknownRequest.status,
      body: unknownRequest.json,
    });
    expect(candidateRequest.json).toEqual({ status: true });
    expect(sender.outbox).toEqual([]);
    expect(await t.client.db.select().from(verifications)).toEqual([]);

    // Even with a valid reset code planted for the candidate (as if it had leaked), the reset
    // fails exactly like a wrong code and no credential is created.
    const hasher = createOtpHasher(getFieldCipher(), t.orgId);
    const ctx = await auth.$context;
    await ctx.internalAdapter.createVerificationValue({
      identifier: `phone-number-reset-${candidatePhone}`,
      value: '123456:0',
      expiresAt: new Date(Date.now() + 60_000),
    });
    const [planted] = await t.client.db.select().from(verifications);
    expect(planted!.value).toBe(`h1.${hasher.hash(planted!.identifier, '123456')}:0`);
    const newPassword = 'candidate-password-789';
    const attempt = await call('/phone-number/reset-password', {
      phoneNumber: candidatePhone,
      otp: '123456',
      newPassword,
    });
    const unknownAttempt = await call('/phone-number/reset-password', {
      phoneNumber: unknownPhone,
      otp: '123456',
      newPassword,
    });
    expect(attempt.status).toBe(400);
    expect(attempt.json?.code).toBe('INVALID_OTP');
    expect(unknownAttempt.status).toBe(400);

    const credentials = await t.client.db
      .select()
      .from(accounts)
      .where(eq(accounts.userId, t.userId('candidate')));
    expect(credentials).toEqual([]);
    const signIn = await call('/sign-in/email', {
      email: t.email('candidate'),
      password: newPassword,
    });
    expect(signIn.status).toBe(401);
    expect(hasSession(signIn.cookie)).toBe(false);
  });

  it('rate-limits OTP sends per IP', async () => {
    const ip = nextIp();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push(
        (await call('/phone-number/send-otp', { phoneNumber: `+91900000030${i}` }, { ip })).status,
      );
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(sender.outbox).toHaveLength(3);
  });

  it('rate-limits OTP sends per phone number across IPs', async () => {
    const phone = '+919000000400';
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await call('/phone-number/send-otp', { phoneNumber: phone })).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect(sender.outbox).toHaveLength(5);
    // The counter key is a keyed hash, not the phone number.
    const keys = await t.client.db.execute<{ key: string }>(sql`select key from rate_limits`);
    expect(keys.rows.some((row) => row.key.includes(phone))).toBe(false);
  });

  it('does not let staff sign in with an OTP', async () => {
    const phone = '+919000000001'; // seeded admin
    await call('/phone-number/send-otp', { phoneNumber: phone });
    const code = sender.latestCode(phone)!;
    const result = await call('/phone-number/verify', { phoneNumber: phone, code });
    expect(hasSession(result.cookie)).toBe(false);
    expect(result.status).toBeGreaterThanOrEqual(400);
  });

  it('never marks a staff number verified by a phone code: someone else may have typed it in', async () => {
    const interviewer = t.userId('interviewer');
    const phone = '+919000000005'; // seeded interviewer
    await t.client.db
      .update(users)
      .set({ phoneNumberVerified: false })
      .where(eq(users.id, interviewer));
    await call('/phone-number/send-otp', { phoneNumber: phone });
    const code = sender.latestCode(phone)!;
    const result = await call('/phone-number/verify', { phoneNumber: phone, code });
    expect(result.status).toBe(400);
    expect(hasSession(result.cookie)).toBe(false);
    const [row] = await t.client.db
      .select({ verified: users.phoneNumberVerified })
      .from(users)
      .where(eq(users.id, interviewer));
    expect(row!.verified).toBe(false);
    await t.client.db
      .update(users)
      .set({ phoneNumberVerified: true })
      .where(eq(users.id, interviewer));
  });

  it('lets no phone endpoint verify a staff number, change a number, or change an address', async () => {
    const hrexec = t.userId('hrexec');
    const own = '+919000000003'; // seeded HR executive
    await t.client.db.update(users).set({ phoneNumberVerified: false }).where(eq(users.id, hrexec));
    const verifiedNow = async () =>
      (
        await t.client.db
          .select({
            verified: users.phoneNumberVerified,
            phone: users.phoneNumber,
            email: users.email,
          })
          .from(users)
          .where(eq(users.id, hrexec))
      )[0]!;
    // The password reset: an unverified staff number gets no code, and no reset can verify it.
    sender.clear();
    expect((await call('/phone-number/request-password-reset', { phoneNumber: own })).status).toBe(
      200,
    );
    expect(sender.latestCode(own)).toBeUndefined();
    const reset = await call('/phone-number/reset-password', {
      phoneNumber: own,
      otp: '123456',
      newPassword: 'a new password nobody asked for',
    });
    expect(reset.status).toBeGreaterThanOrEqual(400);
    // Signed in, "update my number on verify" to a number of one's choosing is refused.
    const signedIn = await call('/sign-in/email', {
      email: t.email('hrexec'),
      password: TEST_PASSWORD,
    });
    expect(hasSession(signedIn.cookie)).toBe(true);
    const other = '+919000077123';
    await call('/phone-number/send-otp', { phoneNumber: other }, { cookie: signedIn.cookie });
    const code = sender.latestCode(other);
    const update = await call(
      '/phone-number/verify',
      { phoneNumber: other, code: code ?? '000000', updatePhoneNumber: true },
      { cookie: signedIn.cookie },
    );
    expect(update.status).toBe(400);
    // Nor does Better Auth change the sign-in address.
    const email = await call(
      '/change-email',
      { newEmail: 'someone.else@demo.solarhr.test' },
      { cookie: signedIn.cookie },
    );
    expect(email.status).toBeGreaterThanOrEqual(400);
    expect(await verifiedNow()).toEqual({ verified: false, phone: own, email: t.email('hrexec') });
    await t.client.db.update(users).set({ phoneNumberVerified: true }).where(eq(users.id, hrexec));
  });

  it('refuses "trust this device", so a reset second factor is asked for again at every sign-in', async () => {
    const email = t.email('manager');
    const first = await call('/sign-in/email', { email, password: TEST_PASSWORD });
    const enabled = await call(
      '/two-factor/enable',
      { password: TEST_PASSWORD },
      { cookie: first.cookie },
    );
    const secret = new URL(String(enabled.json?.totpURI)).searchParams.get('secret')!;
    const code = await createOTP(base32.decode(secret)).totp();
    const trusted = await call(
      '/two-factor/verify-totp',
      { code, trustDevice: true },
      { cookie: first.cookie },
    );
    expect(trusted.status).toBe(400);
    expect(trusted.cookie).not.toMatch(/trust_device/);
    const confirmed = await call('/two-factor/verify-totp', { code }, { cookie: first.cookie });
    expect(confirmed.status).toBe(200);
    const again = await call('/sign-in/email', { email, password: TEST_PASSWORD });
    expect(again.json?.twoFactorRedirect).toBe(true);
    expect(hasSession(again.cookie)).toBe(false);
  });

  it('signs staff in with email + password and then requires TOTP once enrolled', async () => {
    const email = t.email('hradmin');
    const first = await call('/sign-in/email', { email, password: TEST_PASSWORD });
    expect(first.status).toBe(200);
    expect(hasSession(first.cookie)).toBe(true);

    const wrong = await call('/sign-in/email', { email, password: 'not-the-password' });
    expect(wrong.status).toBe(401);

    // Enrol TOTP.
    const enabled = await call(
      '/two-factor/enable',
      { password: TEST_PASSWORD },
      { cookie: first.cookie },
    );
    expect(enabled.status).toBe(200);
    const uri = new URL(String(enabled.json?.totpURI));
    const secret = uri.searchParams.get('secret')!;
    const code = await createOTP(base32.decode(secret)).totp();
    const confirmed = await call('/two-factor/verify-totp', { code }, { cookie: first.cookie });
    expect(confirmed.status).toBe(200);
    const [row] = await t.client.db.select().from(users).where(eq(users.email, email));
    expect(row!.twoFactorEnabled).toBe(true);

    // Next password sign-in stops at the second factor: no session cookie yet.
    const second = await call('/sign-in/email', { email, password: TEST_PASSWORD });
    expect(second.status).toBe(200);
    expect(second.json?.twoFactorRedirect).toBe(true);
    expect(hasSession(second.cookie)).toBe(false);
  });

  it('signs staff in with phone + password', async () => {
    const result = await call('/sign-in/phone-number', {
      phoneNumber: '+919000000008', // seeded employee
      password: TEST_PASSWORD,
    });
    expect(result.status).toBe(200);
    expect(hasSession(result.cookie)).toBe(true);
  });

  it('blocks sign-in when the sign-in policy denies it (IP / geo extension point)', async () => {
    policyDecision = { allow: false, reason: 'outside allowed network' };
    const result = await call('/sign-in/email', {
      email: t.email('payroll'),
      password: TEST_PASSWORD,
    });
    expect(hasSession(result.cookie)).toBe(false);
    expect(result.status).toBeGreaterThanOrEqual(400);
  });

  it('refuses public sign-up and the development OTP sender in production', async () => {
    const signUp = await call('/sign-up/email', {
      email: 'new@demo.solarhr.test',
      password: TEST_PASSWORD,
      name: 'New Person',
    });
    expect(signUp.status).toBeGreaterThanOrEqual(400);
    expect(() =>
      createAuth({
        db: t.client.db,
        orgId: t.orgId,
        baseURL: BASE,
        secret: 'test-secret-test-secret-test-secret-123',
        production: true,
        otpSender: sender,
        cipher: getFieldCipher(),
      }),
    ).toThrow(/development OTP sender/);
  });

  // The last tests of the file, on the employee's login: they change its password.
  describe('a calendar address and the person’s sessions', () => {
    const userId = () => t.userId('employee');
    const feed = async () =>
      (
        await t.client.db.select().from(calendarFeeds).where(eq(calendarFeeds.userId, userId()))
      )[0]!;
    const turnOn = () =>
      t.client.db
        .insert(calendarFeeds)
        .values({
          orgId: t.orgId,
          userId: userId(),
          tokenHash: 'a'.repeat(64),
          issuedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [calendarFeeds.orgId, calendarFeeds.userId],
          set: {
            issuedAt: new Date(),
            issuedDbAt: sql`clock_timestamp()`,
            endedAt: null,
            endedBy: null,
          },
        });
    const sessionsOf = () =>
      t.client.db.select().from(sessions).where(eq(sessions.userId, userId()));
    let password = TEST_PASSWORD;
    const signIn = async () =>
      (await call('/sign-in/email', { email: t.email('employee'), password })).cookie;
    const tokenOf = (cookie: string) =>
      decodeURIComponent(/session_token=([^;]+)/.exec(cookie)![1]!).split('.')[0]!;
    const phoneReset = async (next: string) => {
      const [user] = await t.client.db.select().from(users).where(eq(users.id, userId()));
      const phone = user!.phoneNumber!;
      await call('/phone-number/request-password-reset', { phoneNumber: phone });
      const reset = await call('/phone-number/reset-password', {
        phoneNumber: phone,
        otp: sender.latestCode(phone)!,
        newPassword: next,
      });
      password = next;
      return reset;
    };

    beforeAll(async () => {
      // Calendar addresses are off unless the company turns them on.
      await t.client.db
        .insert(calendarFeedSettings)
        .values({ orgId: t.orgId, offered: true, changedBy: t.userId('admin') });
    });

    it('ends when another device is signed out, and not when nothing was', async () => {
      await turnOn();
      const here = await signIn();
      const there = await signIn();
      // Signing in ends nothing; nor does naming a session that is not there, or this one.
      await call('/revoke-session', { token: 'no-such-session' }, { cookie: here });
      expect((await feed()).endedAt).toBeNull();
      const other = await call('/revoke-session', { token: tokenOf(there) }, { cookie: here });
      expect(other.status).toBe(200);
      expect((await feed()).endedBy).toBe('other_devices');

      for (const path of ['/revoke-other-sessions', '/revoke-sessions']) {
        await turnOn();
        const cookie = await signIn();
        expect((await call(path, {}, { cookie })).status, path).toBe(200);
        expect((await feed()).endedBy, path).toBe('other_devices');
      }
    });

    it('ends on a password change that signs others out, only when it succeeds', async () => {
      await turnOn();
      const change = (cookie: string, current: string, next: string, revoke: boolean) =>
        call(
          '/change-password',
          { currentPassword: current, newPassword: next, revokeOtherSessions: revoke },
          { cookie },
        );
      const refused = await change(await signIn(), 'not-the-password', 'x'.repeat(20), true);
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect((await feed()).endedAt).toBeNull();

      // A change that signs nobody else out leaves the address.
      const kept = 'employee-kept-password-123';
      expect((await change(await signIn(), password, kept, false)).status).toBe(200);
      password = kept;
      expect((await feed()).endedAt).toBeNull();

      const next = 'employee-next-password-456';
      expect((await change(await signIn(), password, next, true)).status).toBe(200);
      password = next;
      expect((await feed()).endedBy).toBe('password_reset');
    });

    it('ends on a password reset with a phone code', async () => {
      await turnOn();
      expect((await phoneReset('employee-reset-password-789')).status).toBe(200);
      expect((await feed()).endedBy).toBe('password_reset');
      const ended = await t.client.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.action, 'calendar.feed.off'), eq(auditLog.entityId, userId())));
      expect(ended.length).toBeGreaterThan(0);
    });

    it('removes the address when neither the record nor the mark can be written', async () => {
      await turnOn();
      const here = await signIn();
      await t.client.pool.query(`
        create function test_no_writes() returns trigger language plpgsql as
        $$ begin raise exception 'refusing writes'; end $$;
        create trigger test_no_mark before update on calendar_feeds
        for each row execute function test_no_writes();
        create trigger test_no_record before insert on audit_log
        for each row when (new.action = 'auth.sessions_revoked')
        execute function test_no_writes();`);
      try {
        expect((await call('/revoke-other-sessions', {}, { cookie: here })).status).toBe(200);
        expect(await feed()).toBeUndefined();
      } finally {
        await t.client.pool.query(`
          drop trigger test_no_mark on calendar_feeds;
          drop trigger test_no_record on audit_log;
          drop function test_no_writes();`);
      }
    });

    it('never lets the address stand in the way of signing sessions out', async () => {
      const token = 't'.repeat(43);
      /** The address is on, and from now its row cannot be written. */
      const breakFeed = async () => {
        await turnOn();
        await t.client.db
          .update(calendarFeeds)
          .set({ tokenHash: hashCalendarToken(token) })
          .where(eq(calendarFeeds.userId, userId()));
        expect(await findCalendarFeed(t.client.db, token)).not.toBeNull();
        await t.client.pool.query(`
          create function test_feed_fails() returns trigger language plpgsql as
          $$ begin raise exception 'the feed cannot be written'; end $$;
          create trigger test_feed_fails before update on calendar_feeds
          for each row execute function test_feed_fails();`);
      };
      const mend = () =>
        t.client.pool.query(`
          drop trigger test_feed_fails on calendar_feeds;
          drop function test_feed_fails();`);
      /** The row could not be marked, and the address is refused all the same. */
      const refused = async (by: string) => {
        expect((await feed()).endedAt).toBeNull();
        expect(await findCalendarFeed(t.client.db, token)).toBeNull();
        const status = await withScope(t.client.db, await t.actor('employee'), (s) =>
          calendarFeedStatus(s),
        );
        expect(status).toMatchObject({ issuedAt: null, ended: { by } });
      };

      const here = await signIn();
      await signIn();
      await breakFeed();
      try {
        expect((await call('/revoke-other-sessions', {}, { cookie: here })).status).toBe(200);
        expect(await sessionsOf()).toHaveLength(1);
        await refused('other_devices');
      } finally {
        await mend();
      }

      await breakFeed();
      try {
        expect((await phoneReset('employee-last-password-321')).status).toBe(200);
        expect(await sessionsOf()).toEqual([]);
        await refused('password_reset');
      } finally {
        await mend();
      }
    });
  });
});
