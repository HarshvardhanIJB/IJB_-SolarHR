import { timingSafeEqual } from 'node:crypto';
import { APIError } from 'better-auth/api';
import type { GenericEndpointContext } from '@better-auth/core';
import type { FieldCipher } from '../crypto/field-cipher';

/*
 * Phone OTPs at rest. Better Auth's phone-number plugin stores `<code>:<attempts>` in
 * `verifications.value`. We replace the code with a keyed HMAC bound to the (hashed) identifier
 * when the row is written, and verify through the plugin's `verifyOTP` option with the same
 * algorithm as the plugin itself (atomic consume, attempt counter, expiry), comparing hashes in
 * constant time. A database reader cannot recover or replay the code.
 */

const PREFIX = 'h1.';
/** Plain values written by the plugin: digits, colon, attempt count. */
const PLAIN_OTP = /^(\d+):(\d+)$/;

export interface OtpHasher {
  hash(storedIdentifier: string, code: string): string;
}

export function createOtpHasher(cipher: FieldCipher, orgId: string): OtpHasher {
  return {
    hash: (storedIdentifier, code) =>
      cipher.blindIndex(`${storedIdentifier}|${code}`, { orgId, kind: 'otp' }),
  };
}

/** Rewrites a plain `<code>:<n>` verification value to `h1.<hmac>:<n>`; leaves anything else. */
export function hashOtpValue(hasher: OtpHasher, storedIdentifier: string, value: string): string {
  const match = PLAIN_OTP.exec(value);
  if (!match) return value;
  return `${PREFIX}${hasher.hash(storedIdentifier, match[1]!)}:${match[2]}`;
}

function parse(value: string): { hash: string; attempts: number } | null {
  if (!value.startsWith(PREFIX)) return null;
  const separator = value.lastIndexOf(':');
  const attempts = Number(value.slice(separator + 1));
  return {
    hash: value.slice(PREFIX.length, separator),
    attempts: Number.isSafeInteger(attempts) && attempts > 0 ? attempts : 0,
  };
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const fail = (status: 'BAD_REQUEST' | 'FORBIDDEN', code: string, message: string) =>
  new APIError(status, { code, message });

/** Better Auth's identifiers for phone OTPs (see the phone-number plugin). */
function identifierFor(path: string | undefined, phoneNumber: string): string {
  return path === '/phone-number/reset-password'
    ? `phone-number-reset-${phoneNumber}`
    : `phone-number-otp-${phoneNumber}`;
}

const RESET_PATH = '/phone-number/reset-password';

/**
 * The phone-number plugin's `verifyOTP` option, checking hashed codes. For password reset,
 * `canResetPassword` must also accept the number; otherwise the result is the same INVALID_OTP a
 * wrong code gets, so a leaked code cannot create a credential and nothing reveals the account.
 */
export function createHashedOtpVerifier(
  hasher: OtpHasher,
  allowedAttempts: number,
  canResetPassword: (phoneNumber: string) => Promise<boolean> = async () => false,
) {
  return async (
    { phoneNumber, code }: { phoneNumber: string; code: string },
    ctx?: GenericEndpointContext,
  ): Promise<boolean> => {
    if (!ctx) return false;
    const internal = ctx.context.internalAdapter;
    const identifier = identifierFor(ctx.path, phoneNumber);

    const existing = await internal.findVerificationValue(identifier);
    if (!existing) throw fail('BAD_REQUEST', 'OTP_NOT_FOUND', 'OTP not found');
    if (existing.expiresAt < new Date()) {
      await internal.deleteVerificationByIdentifier(identifier);
      throw fail('BAD_REQUEST', 'OTP_EXPIRED', 'OTP expired');
    }
    if ((parse(existing.value)?.attempts ?? 0) >= allowedAttempts) {
      await internal.deleteVerificationByIdentifier(identifier);
      throw fail('FORBIDDEN', 'TOO_MANY_ATTEMPTS', 'Too many attempts');
    }

    // Consuming the row is the race gate: only one concurrent caller gets it.
    const consumed = await internal.consumeVerificationValue(identifier);
    const stored = consumed ? parse(consumed.value) : null;
    if (!consumed || !stored) throw fail('BAD_REQUEST', 'INVALID_OTP', 'Invalid OTP');
    if (stored.attempts >= allowedAttempts) {
      throw fail('FORBIDDEN', 'TOO_MANY_ATTEMPTS', 'Too many attempts');
    }
    if (!sameHash(hasher.hash(consumed.identifier, code), stored.hash)) {
      await internal.createVerificationValue({
        identifier,
        value: `${PREFIX}${stored.hash}:${stored.attempts + 1}`,
        expiresAt: consumed.expiresAt,
      });
      throw fail('BAD_REQUEST', 'INVALID_OTP', 'Invalid OTP');
    }
    if (ctx.path === RESET_PATH && !(await canResetPassword(phoneNumber))) {
      throw fail('BAD_REQUEST', 'INVALID_OTP', 'Invalid OTP');
    }
    return true;
  };
}
