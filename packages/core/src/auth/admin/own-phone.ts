import { randomInt, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, like } from '@solarhr/db/orm';
import { users, verifications } from '@solarhr/db';
import type { ScopedSession } from '../../access/scope';
import { writeAudit } from '../../audit/audit';
import type { FieldCipher } from '../../crypto/field-cipher';
import { getFieldCipher } from '../../crypto/sensitive';
import { AccessDeniedError, ConflictError, ValidationError } from '../../errors';
import { consumeRateLimit } from '../rate-limit';
import type { OtpSender } from '../otp-sender';
import { actorUserId, withOwnerRights } from './shared';

/*
 * A person verifies their OWN phone number: signed in, second factor enrolled (the screens' procedure
 * requires both), a six-digit code sent by text to the number their login has now, typed back within
 * five minutes, three tries. Only then is the number verified, and only then can it be used to reset
 * the password by phone code. Nobody can verify somebody else's number: an administrator who types
 * a new number in leaves it unverified (the `users` trigger), and Better Auth's own phone endpoints
 * refuse staff numbers. Without a text-message provider this says so and does nothing.
 */

const CODE_MINUTES = 5;
const TRIES = 3;
const IDENTIFIER = 'own-phone:';

export interface OwnPhoneOptions {
  sender: OtpSender;
  cipher?: FieldCipher;
  now?: Date;
}

async function myLogin(s: ScopedSession) {
  const me = actorUserId(s.actor);
  const [user] = await s.tx
    .select({
      id: users.id,
      phone: users.phoneNumber,
      verified: users.phoneNumberVerified,
      userType: users.userType,
      twoFactor: users.twoFactorEnabled,
    })
    .from(users)
    .where(and(eq(users.id, me), eq(users.orgId, s.actor.orgId)));
  if (!user || user.userType !== 'staff') throw new AccessDeniedError();
  // A number is verified only by someone who has proved their sign-in with a second factor.
  if (!user.twoFactor) throw new ConflictError('errors.access.twoFactorFirst');
  if (!user.phone) throw new ConflictError('errors.access.noPhone');
  return { ...user, phone: user.phone };
}

/** Bound to the login and to the number: a code for an earlier number never verifies a new one. */
function identifierOf(cipher: FieldCipher, orgId: string, userId: string, phone: string) {
  return `${IDENTIFIER}${userId}:${cipher.blindIndex(phone, { orgId, kind: 'phone' })}`;
}

function digest(cipher: FieldCipher, orgId: string, identifier: string, code: string) {
  return cipher.blindIndex(`${identifier}|${code}`, { orgId, kind: 'otp' });
}

/** Sends a code to the person's own number. */
export async function sendOwnPhoneCode(
  s: ScopedSession,
  options: OwnPhoneOptions,
): Promise<{ sentTo: string }> {
  const login = await myLogin(s);
  if (login.verified) throw new ConflictError('errors.access.phoneAlreadyVerified');
  if (options.sender.unavailable) throw new ConflictError('errors.access.smsNotSetUp');
  const cipher = options.cipher ?? getFieldCipher();
  const now = options.now ?? new Date();
  const identifier = identifierOf(cipher, s.actor.orgId, login.id, login.phone);
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await withOwnerRights(s.tx, async () => {
    const limit = await consumeRateLimit(s.tx, s.actor.orgId, `own-phone-send:${login.id}`, {
      window: 3600,
      max: 5,
    });
    if (!limit.allowed) throw new ConflictError('errors.access.tooManyTries');
    await s.tx
      .delete(verifications)
      .where(like(verifications.identifier, `${IDENTIFIER}${login.id}:%`));
    await s.tx.insert(verifications).values({
      orgId: s.actor.orgId,
      identifier,
      value: `${digest(cipher, s.actor.orgId, identifier, code)}:0`,
      expiresAt: new Date(now.getTime() + CODE_MINUTES * 60_000),
    });
    await writeAudit(s.tx, s.actor, {
      action: 'access.own_phone_code_sent',
      entityType: 'core.user',
      entityId: login.id,
    });
  });
  await options.sender.send({ phoneNumber: login.phone, code, purpose: 'verify' });
  return { sentTo: `•••• ${login.phone.slice(-4)}` };
}

export type OwnPhoneResult =
  | { verified: true }
  | { verified: false; error: 'errors.access.badCode' | 'errors.access.codeExpired' };

/**
 * Checks the code; on a match the person's number is verified (with the owner's rights). A wrong
 * code is answered, not thrown, so the try it used is kept when the transaction commits.
 */
export async function verifyOwnPhone(
  s: ScopedSession,
  code: string,
  options: Omit<OwnPhoneOptions, 'sender'> = {},
): Promise<OwnPhoneResult> {
  if (!/^\d{6}$/.test(code)) throw new ValidationError('errors.access.badCode');
  const login = await myLogin(s);
  const cipher = options.cipher ?? getFieldCipher();
  const now = options.now ?? new Date();
  const identifier = identifierOf(cipher, s.actor.orgId, login.id, login.phone);
  return withOwnerRights(s.tx, async () => {
    const [row] = await s.tx
      .select()
      .from(verifications)
      .where(and(eq(verifications.identifier, identifier), gt(verifications.expiresAt, now)))
      .for('update');
    if (!row) return { verified: false, error: 'errors.access.codeExpired' } as const;
    const separator = row.value.lastIndexOf(':');
    const stored = row.value.slice(0, separator);
    const tries = Number(row.value.slice(separator + 1)) + 1;
    const typed = digest(cipher, s.actor.orgId, identifier, code);
    const match =
      stored.length === typed.length && timingSafeEqual(Buffer.from(stored), Buffer.from(typed));
    if (!match) {
      if (tries >= TRIES) await s.tx.delete(verifications).where(eq(verifications.id, row.id));
      else
        await s.tx
          .update(verifications)
          .set({ value: `${stored}:${tries}` })
          .where(eq(verifications.id, row.id));
      return {
        verified: false,
        error: tries >= TRIES ? 'errors.access.codeExpired' : 'errors.access.badCode',
      } as const;
    }
    await s.tx.delete(verifications).where(eq(verifications.id, row.id));
    await s.tx
      .update(users)
      .set({ phoneNumberVerified: true, updatedAt: now })
      .where(and(eq(users.id, login.id), eq(users.phoneNumber, login.phone)));
    await writeAudit(s.tx, s.actor, {
      action: 'access.own_phone_verified',
      entityType: 'core.user',
      entityId: login.id,
    });
    return { verified: true as const };
  });
}
