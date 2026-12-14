import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import { auditLog, sessions, users } from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { systemActor } from '../access/actor';
import { getFieldCipher } from '../crypto/sensitive';
import { createAuth, type Auth } from './auth';
import {
  createDemoOtpSender,
  demoPlugin,
  DEMO_PEOPLE_ORDER,
  listDemoPeople,
  type DemoOtpSender,
} from './demo';
import { createDevOtpSender, type DevOtpSender } from './otp-sender';
import { provisionStaffUser } from './provision';

/** The panel keys the core seed makes; the demo story adds the others on a demo deployment. */
const STORY_KEYS = new Set(['payrollexec', 'itsupport', 'officeadmin']);
const SEEDED_KEYS = DEMO_PEOPLE_ORDER.filter((key) => !STORY_KEYS.has(key));

const BASE = 'http://localhost:3000';
const gate = await databaseTestGate();
let ipCounter = 0;
const nextIp = () => `10.7.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

async function call(
  auth: Auth,
  path: string,
  body: unknown,
  method: 'POST' | 'GET' = 'POST',
): Promise<{ status: number; json: Record<string, unknown> | null; cookie: string }> {
  const response = await auth.handler(
    new Request(`${BASE}/api/auth${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        origin: BASE,
        'x-forwarded-for': nextIp(),
      },
      ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
    }),
  );
  const text = await response.text();
  return {
    status: response.status,
    json: text.startsWith('{') ? (JSON.parse(text) as Record<string, unknown>) : null,
    cookie: response.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; '),
  };
}

const hasSession = (cookie: string) => /solarhr\.session_token=[^;\s]+/.test(cookie);

/** The demo switch: on it adds the panel's sign-in and codes on screen; off, none of it exists. */
describe.skipIf(!gate.available)('demo mode (database)', () => {
  let t: SeededTestDatabase;
  let demoAuth: Auth;
  let plainAuth: Auth;
  let demoSender: DemoOtpSender;
  let devSender: DevOtpSender;

  const make = (extra: Partial<Parameters<typeof createAuth>[0]>) =>
    createAuth({
      db: t.client.db,
      orgId: t.orgId,
      baseURL: BASE,
      secret: 'test-secret-test-secret-test-secret-123',
      production: false,
      otpSender: devSender,
      cipher: getFieldCipher(),
      ...extra,
    });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    devSender = createDevOtpSender({ log: false });
    demoSender = createDemoOtpSender();
    demoAuth = make({
      otpSender: demoSender,
      extraPlugins: [demoPlugin({ db: t.client.db, orgId: t.orgId, sender: demoSender })],
    });
    plainAuth = make({});
  });
  afterAll(() => t?.drop());

  it('lists the seeded demo people by role, in panel order', async () => {
    const people = await listDemoPeople(t.client.db, t.orgId);
    expect(people.map((p) => p.key)).toEqual(SEEDED_KEYS);
    expect(people.find((p) => p.key === 'candidate')?.userType).toBe('candidate');
    expect(people.find((p) => p.key === 'hradmin')?.userType).toBe('staff');
  });

  it.each(SEEDED_KEYS)(
    'signs in as %s from the panel, with an audited session',
    async (key) => {
      const result = await call(demoAuth, '/demo/sign-in', { key });
      expect(result.status).toBe(200);
      expect(result.json).toMatchObject({
        ok: true,
        redirect: key === 'candidate' ? '/candidate' : '/staff',
      });
      expect(hasSession(result.cookie)).toBe(true);
      // The cookie is a real session for that person.
      const response = await demoAuth.handler(
        new Request(`${BASE}/api/auth/get-session`, { headers: { cookie: result.cookie } }),
      );
      const body = (await response.json()) as { user: { email: string } };
      expect(body.user.email).toBe(`${key}@demo.solarhr.test`);
      const audited = await t.client.db
        .select({ action: auditLog.action })
        .from(auditLog)
        .where(eq(auditLog.entityId, t.userId(key)));
      expect(audited.some((row) => row.action === 'auth.sign_in')).toBe(true);
    },
  );

  it('refuses anyone who is not a listed demo person, and disabled demo people', async () => {
    expect((await call(demoAuth, '/demo/sign-in', { key: 'someone-else' })).status).toBe(400);
    expect(
      (await call(demoAuth, '/demo/sign-in', { email: 'admin@demo.solarhr.test' })).status,
    ).toBe(400);
    // A real (non-demo-domain) staff account cannot be reached through the panel: only the fixed
    // list of keys works, and each means `<key>@demo.solarhr.test`.
    const real = await provisionStaffUser(t.client.db, systemActor(t.orgId), {
      name: 'Real Person',
      email: 'real.person@example.test',
      password: 'a-long-enough-password-1',
      phoneNumber: '+919000000777',
    });
    expect((await call(demoAuth, '/demo/sign-in', { key: 'real.person' })).status).toBe(400);
    expect(
      (
        await t.client.db
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.userId, real.id))
      ).length,
    ).toBe(0);

    const countSessions = async () =>
      (
        await t.client.db
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.userId, t.userId('employee')))
      ).length;
    const before = await countSessions();
    await t.client.db
      .update(users)
      .set({ status: 'disabled' })
      .where(eq(users.id, t.userId('employee')));
    expect((await call(demoAuth, '/demo/sign-in', { key: 'employee' })).status).toBe(404);
    await t.client.db
      .update(users)
      .set({ status: 'active' })
      .where(eq(users.id, t.userId('employee')));
    expect(await countSessions()).toBe(before);
  });

  it('shows the phone code in the response instead of sending it (candidate sign-in)', async () => {
    const phone = '+919000000301';
    const sent = await call(demoAuth, '/phone-number/send-otp', { phoneNumber: phone });
    expect(sent.status).toBe(200);
    const code = sent.json?.demoCode as string;
    expect(code).toMatch(/^\d{6}$/);
    // Handed out once, and the code really signs the candidate in.
    expect(demoSender.take(phone)).toBeUndefined();
    const verified = await call(demoAuth, '/phone-number/verify', { phoneNumber: phone, code });
    expect(verified.status).toBe(200);
    expect(hasSession(verified.cookie)).toBe(true);
  });

  it('shows the code for the first-password flow, only for eligible staff', async () => {
    const eligible = await call(demoAuth, '/phone-number/request-password-reset', {
      phoneNumber: '+919000000002',
    });
    expect(eligible.status).toBe(200);
    expect(eligible.json?.demoCode).toMatch(/^\d{6}$/);
    // A number that gets no code gets no demoCode either, and the answer is the usual one.
    const unknown = await call(demoAuth, '/phone-number/request-password-reset', {
      phoneNumber: '+919000000888',
    });
    expect(unknown.json).toEqual({ status: true });
  });

  describe('with demo mode off (the deployment as it always was)', () => {
    it('has no demo endpoints at all', async () => {
      const signIn = await call(plainAuth, '/demo/sign-in', { key: 'hradmin' });
      expect(signIn.status).toBe(404);
      expect(hasSession(signIn.cookie)).toBe(false);
    });

    it('never puts a code in a response; the dev sender behaves as before', async () => {
      devSender.clear();
      const phone = '+919000000302';
      const sent = await call(plainAuth, '/phone-number/send-otp', { phoneNumber: phone });
      expect(sent.status).toBe(200);
      expect(JSON.stringify(sent.json)).not.toContain('demoCode');
      expect(devSender.latestCode(phone)).toMatch(/^\d{6}$/);
      expect(JSON.stringify(sent.json)).not.toContain(devSender.latestCode(phone)!);
    });

    it('still refuses a development sender in production, and the demo sender is not one', () => {
      expect(() => make({ production: true, otpSender: devSender })).toThrow();
      expect(() => make({ production: true, otpSender: demoSender })).not.toThrow();
      expect(createDemoOtpSender().developmentOnly).toBe(false);
    });
  });
});
