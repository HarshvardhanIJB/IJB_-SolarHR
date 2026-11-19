import { describe, expect, it } from 'vitest';
import { authErrorKey } from './auth-errors';
import en from '../../messages/en/auth.json';

describe('authErrorKey', () => {
  it.each([
    [{ code: 'INVALID_EMAIL_OR_PASSWORD', status: 401 }, 'invalidCredentials'],
    [{ code: 'FAILED_TO_CREATE_SESSION', status: 401 }, 'signInRefused'],
    [{ code: 'FAILED_TO_CREATE_SESSION', status: 500 }, 'signInRefused'],
    [{ code: 'INVALID_OTP', status: 400 }, 'invalidCode'],
    [{ code: 'OTP_EXPIRED', status: 400 }, 'expiredCode'],
    [{ code: 'OTP_NOT_FOUND', status: 400 }, 'expiredCode'],
    [{ code: 'TOO_MANY_ATTEMPTS', status: 403 }, 'attemptsExhausted'],
    [{ code: 'INVALID_CODE', status: 400 }, 'invalidTotp'],
    [{ code: 'ACCOUNT_TEMPORARILY_LOCKED', status: 429 }, 'totpLocked'],
    [{ status: 429, message: 'Too many requests. Please try again later.' }, 'rateLimited'],
    [{ status: 429, message: 'errors.auth.otpRateLimited' }, 'rateLimited'],
    [{ status: 0 }, 'network'],
    [{ status: 500, message: 'Internal detail that must never be shown' }, 'generic'],
    [null, 'generic'],
  ] as const)('%j → %s', (error, key) => {
    expect(authErrorKey(error)).toBe(key);
  });

  it('every key has a message', () => {
    const keys = Object.keys(en.errors);
    for (const key of [
      'generic',
      'network',
      'invalidCredentials',
      'signInRefused',
      'rateLimited',
      'invalidPhone',
      'invalidCode',
      'expiredCode',
      'attemptsExhausted',
      'invalidTotp',
      'invalidBackup',
      'totpLocked',
      'twoFactorExpired',
      'wrongPassword',
      'passwordPolicy',
      'sessionGone',
    ]) {
      expect(keys).toContain(key);
    }
  });
});
