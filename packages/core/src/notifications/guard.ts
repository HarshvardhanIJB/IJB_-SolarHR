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

/*
 * A sensitive number stands on its own: never part of a longer word, identifier or link. Before the
 * number patterns look at the text, links, paths, UUIDs and long hexadecimal or base64 tokens are
 * blanked out (a UUID's last block can read as "a" and eleven digits, about one link in sixty), and
 * a number must not touch a letter, a digit, a hyphen or an underscore on either side. A number in
 * prose is still found: "A/c 123456789012", "1234 5678 9012.", "Aadhaar: 1234-5678-9012".
 */

/**
 * Links and paths (up to their query string, which is still checked: a number passed as a link
 * parameter is still found), UUIDs, and opaque tokens: digits in them are not numbers.
 */
const NOT_PROSE = [
  /\b(?:https?:\/\/|www\.)[^\s?#]+/giu,
  /(?<![^\s("'<[])\/[^\s?#]+/gu,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu,
  // A run of 16 or more token characters with letters and digits in it (hex, base64, ids). No slash
  // and no plus sign: people write bank details as "12345678901234/HDFC0001234", and that number must
  // still be found; a base64 token is split at those characters and its long pieces still blanked.
  // A hyphen or an underscore may join it: a number joined to a word by either is deliberately not read
  // as one (the boundary rule below), so blanking it changes nothing.
  /(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{16,}={0,2}/gu,
];

function proseOf(text: string): string {
  return NOT_PROSE.reduce((t, pattern) => t.replace(pattern, ' '), text);
}

const PATTERNS: { kind: string; pattern: RegExp; prose?: boolean }[] = [
  // Aadhaar: 12 digits, optionally grouped 4-4-4.
  {
    kind: 'aadhaar',
    prose: true,
    pattern: /(?<![\p{L}\p{N}_-])\d{4}[\s-]?\d{4}[\s-]?\d{4}(?![\p{L}\p{N}_-])/u,
  },
  // PAN: AAAAA9999A.
  { kind: 'pan', pattern: /\b[A-Za-z]{5}\d{4}[A-Za-z]\b/ },
  // Bank account numbers: 9 to 18 consecutive digits.
  {
    kind: 'bank_account',
    prose: true,
    pattern: /(?<![\p{L}\p{N}_-])\d{9,18}(?![\p{L}\p{N}_-])/u,
  },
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
  const prose = proseOf(text);
  for (const { kind, pattern, prose: onProse } of PATTERNS)
    if (pattern.test(onProse ? prose : text)) return kind;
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
