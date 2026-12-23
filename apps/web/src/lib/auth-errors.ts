/**
 * Maps what the auth API returns to a translation key under `auth.errors`. Raw error text from the
 * server is never shown to people: unknown failures fall back to `generic`.
 */
export type AuthErrorKey =
  | 'generic'
  | 'network'
  | 'invalidCredentials'
  | 'signInRefused'
  | 'rateLimited'
  | 'smsNotSetUp'
  | 'invalidPhone'
  | 'invalidCode'
  | 'expiredCode'
  | 'attemptsExhausted'
  | 'invalidTotp'
  | 'invalidBackup'
  | 'totpLocked'
  | 'twoFactorExpired'
  | 'wrongPassword'
  | 'passwordPolicy'
  | 'sessionGone';

export interface AuthApiError {
  code?: string | undefined;
  status?: number | undefined;
  message?: string | undefined;
}

const byCode: Record<string, AuthErrorKey> = {
  INVALID_EMAIL_OR_PASSWORD: 'invalidCredentials',
  INVALID_PASSWORD: 'wrongPassword',
  CREDENTIAL_ACCOUNT_NOT_FOUND: 'invalidCredentials',
  // Raised when the server declines to create a session: disabled account, sign-in policy
  // (IP / geo rules), wrong org, or an OTP sign-in by a staff user.
  FAILED_TO_CREATE_SESSION: 'signInRefused',
  USER_BANNED: 'signInRefused',
  INVALID_PHONE_NUMBER: 'invalidPhone',
  INVALID_OTP: 'invalidCode',
  OTP_EXPIRED: 'expiredCode',
  OTP_NOT_FOUND: 'expiredCode',
  OTP_HAS_EXPIRED: 'expiredCode',
  TOO_MANY_ATTEMPTS: 'attemptsExhausted',
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: 'attemptsExhausted',
  INVALID_CODE: 'invalidTotp',
  INVALID_BACKUP_CODE: 'invalidBackup',
  ACCOUNT_TEMPORARILY_LOCKED: 'totpLocked',
  INVALID_TWO_FACTOR_COOKIE: 'twoFactorExpired',
  PASSWORD_TOO_SHORT: 'passwordPolicy',
  PASSWORD_TOO_LONG: 'passwordPolicy',
  SESSION_NOT_FOUND: 'sessionGone',
};

export function authErrorKey(error: AuthApiError | null | undefined): AuthErrorKey {
  if (!error) return 'generic';
  if (error.code && byCode[error.code]) return byCode[error.code]!;
  // The server's own per-phone limiter sends a translation key as the message, without a code.
  if (error.status === 429 || error.message === 'errors.auth.otpRateLimited') return 'rateLimited';
  // No SMS provider on this site (production without one): phone codes cannot be sent.
  if (error.message === 'errors.auth.smsNotSetUp') return 'smsNotSetUp';
  // No HTTP status means the request never completed.
  if (error.status === undefined || error.status === 0) return 'network';
  return 'generic';
}
