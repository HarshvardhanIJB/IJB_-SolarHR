import { ValidationError } from '../errors';

/*
 * Sensitive-value guard for notification content. Aadhaar, PAN, bank account numbers, salary
 * figures and one-time codes must never reach a notification body, a delivery row or a log line.
 * Variable names are checked when an event is declared; values and rendered text when sending.
 * Errors name the variable, never the value.
 */

export class SensitiveContentError extends ValidationError {
  constructor(readonly field: string) {
    super('errors.notifications.sensitiveContent', `Sensitive value in notification (${field})`);
  }
}

/** Words that make a variable name sensitive (camelCase and snake_case are split into words). */
const SENSITIVE_WORDS = new Set([
  'aadhaar',
  'aadhar',
  'uid',
  'pan',
  'bank',
  'iban',
  'ifsc',
  'salary',
  'ctc',
  'gross',
  'net',
  'pay',
  'payslip',
  'otp',
  'passcode',
  'password',
  'secret',
  'token',
  'pin',
]);

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

export function isSensitiveName(name: string): boolean {
  const parts = words(name);
  if (parts.some((part) => SENSITIVE_WORDS.has(part))) return true;
  const joined = parts.join('');
  return joined.includes('accountnumber') || joined.includes('accountno');
}

const PATTERNS: { kind: string; pattern: RegExp }[] = [
  // Aadhaar: 12 digits, optionally grouped 4-4-4.
  { kind: 'aadhaar', pattern: /(?<![\d-])\d{4}[\s-]?\d{4}[\s-]?\d{4}(?![\d-])/ },
  // PAN: AAAAA9999A.
  { kind: 'pan', pattern: /\b[A-Za-z]{5}\d{4}[A-Za-z]\b/ },
  // Bank account numbers: 9 to 18 consecutive digits.
  { kind: 'bank_account', pattern: /(?<![\d-])\d{9,18}(?![\d-])/ },
  // One-time codes: a 4–8 digit number near "otp", "code", "pin" or "passcode".
  {
    kind: 'otp',
    pattern:
      /\b(otp|code|passcode|pin|verification)\b[^\d]{0,24}\d{4,8}\b|\b\d{4,8}\b[^\d]{0,24}\b(otp|code|passcode)\b/i,
  },
  // Salary figures written out next to a salary word.
  {
    kind: 'salary',
    pattern:
      /\b(salary|ctc|gross|net pay|take[- ]home|payslip)\b[^\n]{0,24}(₹|rs\.?|inr)?\s?\d[\d,]{2,}/i,
  },
];

/** The kind of sensitive value found in `text`, or null. */
export function findSensitiveValue(text: string): string | null {
  for (const { kind, pattern } of PATTERNS) if (pattern.test(text)) return kind;
  return null;
}

/** Throws SensitiveContentError when `text` holds something that looks like a sensitive value. */
export function assertNoSensitiveText(field: string, text: string | null | undefined): void {
  if (text && findSensitiveValue(text)) throw new SensitiveContentError(field);
}

/** Checks variable names and values of a notification before rendering. */
export function assertSafeVariables(vars: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(vars)) {
    if (isSensitiveName(name)) throw new SensitiveContentError(name);
    if (value === null || value === undefined) continue;
    if (typeof value === 'bigint') throw new SensitiveContentError(name); // money is never shown
    assertNoSensitiveText(name, String(value));
  }
}
