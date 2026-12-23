import {
  assertDemoDatabase,
  createAuth,
  createDemoOtpSender,
  createDevOtpSender,
  createUnavailableOtpSender,
  demoPlugin,
  findOrgIdBySlug,
  getEnv,
  getFieldCipher,
  type Auth,
  type OtpSender,
  type SignInPolicy,
} from '@solarhr/core';
import { getDb } from './db';
import { testOtpSenderFromEnv } from './test-otp-sender';

/*
 * The deployment's Better Auth instance, served at /api/auth/*. Later packages plug in:
 *   setOtpSender(smsSender)        — real SMS delivery (without one, phone codes are refused)
 *   setSignInPolicy(policy)        — IP / geo restrictions
 * Both must be called before the first request.
 */

let otpSender: OtpSender | undefined;
let signInPolicy: SignInPolicy | undefined;
const globalForAuth = globalThis as unknown as { solarhrAuth?: Promise<Auth> | undefined };

export function setOtpSender(sender: OtpSender): void {
  otpSender = sender;
}

export function setSignInPolicy(policy: SignInPolicy): void {
  signInPolicy = policy;
}

function defaultOtpSender(): OtpSender {
  const env = getEnv();
  // Browser tests only: writes codes to a file named by SOLARHR_E2E_OTP_FILE; throws in production.
  const testSender = testOtpSenderFromEnv(env.NODE_ENV);
  if (testSender) return testSender;
  // Production with no SMS provider: staff sign in with password and authenticator app; every
  // phone-code request is refused in words (errors.auth.smsNotSetUp). The site still starts.
  if (env.NODE_ENV === 'production') return createUnavailableOtpSender();
  // Codes reach the console only in development, never in test or production.
  return createDevOtpSender({ log: env.NODE_ENV === 'development' });
}

/** The text-message sender of this site, for codes SolarHR sends itself (a person verifying their own number). */
export function getOtpSender(): OtpSender {
  return otpSender ?? defaultOtpSender();
}

async function buildAuth(): Promise<Auth> {
  const env = getEnv();
  const { db } = getDb();
  const orgId = await findOrgIdBySlug(db, env.AUTH_ORG_SLUG);
  // Demo mode only (DEMO_MODE=true): codes are shown on screen instead of being sent, and the
  // "sign in as" panel can start a session for a seeded demo person. With it off, neither exists.
  // The demo interlock: neither is built unless the database is marked as a demo database.
  if (env.DEMO_MODE) await assertDemoDatabase(db);
  const demoSender = env.DEMO_MODE ? createDemoOtpSender() : null;
  return createAuth({
    db,
    orgId,
    baseURL: env.APP_URL,
    secret: env.BETTER_AUTH_SECRET,
    production: env.NODE_ENV === 'production',
    otpSender: demoSender ?? otpSender ?? defaultOtpSender(),
    ...(demoSender ? { extraPlugins: [demoPlugin({ db, orgId, sender: demoSender })] } : {}),
    cipher: getFieldCipher(),
    ...(signInPolicy ? { signInPolicy } : {}),
  });
}

export function getAuth(): Promise<Auth> {
  globalForAuth.solarhrAuth ??= buildAuth().catch((error: unknown) => {
    globalForAuth.solarhrAuth = undefined;
    throw error;
  });
  return globalForAuth.solarhrAuth;
}
