import { createHash, randomBytes } from 'node:crypto';
import {
  findOrgIdBySlug,
  getEnv,
  getFieldCipher,
  provisionStaffUser,
  systemActor,
} from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';

/*
 * Direct database access for browser tests only: creates throw-away staff users with a known
 * password, and moves a one-time code's expiry into the past. Uses the same DATABASE_URL the web
 * server under test uses (the e2e database, never production).
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 2 });
  return client;
}

export interface TestStaff {
  id: string;
  name: string;
  email: string;
  password: string;
  phone: string;
}

function digits(count: number): string {
  return Array.from(randomBytes(count), (b) => b % 10).join('');
}

/** A random Indian mobile number in E.164, unique per call. */
export function randomPhone(): string {
  return `+919${digits(9)}`;
}

/** A new staff login with a known password and phone (invented person; never a real one). */
export async function createStaff(
  overrides: Partial<Pick<TestStaff, 'name' | 'phone'>> = {},
): Promise<TestStaff> {
  const { db } = database();
  const env = getEnv();
  const orgId = await findOrgIdBySlug(db, env.AUTH_ORG_SLUG);
  const suffix = randomBytes(4).toString('hex');
  const staff = {
    name: overrides.name ?? 'Asha Verma',
    email: `e2e-${suffix}@demo.solarhr.test`,
    password: `Test-pass-${suffix}-${suffix}`,
    phone: overrides.phone ?? randomPhone(),
  };
  const { id } = await provisionStaffUser(db, systemActor(orgId), {
    name: staff.name,
    email: staff.email,
    phoneNumber: staff.phone,
    password: staff.password,
  });
  return { id, ...staff };
}

/** Makes the sign-in code last sent to `phone` already expired. */
export async function expireSignInCode(phone: string): Promise<void> {
  const identifier = createHash('sha256').update(`phone-number-otp-${phone}`).digest('base64url');
  const result = await database().pool.query(
    `update verifications set expires_at = now() - interval '1 minute' where identifier = $1`,
    [identifier],
  );
  if (result.rowCount === 0) throw new Error('No sign-in code found to expire');
}

/** Disables a user, as an administrator would. */
export async function disableUser(email: string): Promise<void> {
  await database().pool.query(`update users set status = 'disabled' where email = $1`, [email]);
}

/**
 * Clears the server's hourly send counter for one phone number. Only for the fixed numbers the
 * screen tours use (so re-runs do not hit the per-phone limit). Deliberately never touches other
 * rows: a table-wide delete races with other workers' counters.
 */
export async function clearPhoneRateLimit(phone: string): Promise<void> {
  const { db, pool } = database();
  const orgId = await findOrgIdBySlug(db, getEnv().AUTH_ORG_SLUG);
  const phoneKey = getFieldCipher().blindIndex(phone, { orgId, kind: 'phone' });
  await pool.query(`delete from rate_limits where org_id = $1 and key = $2`, [
    orgId,
    `otp-phone:${phoneKey}`,
  ]);
}

export async function closeTestDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
