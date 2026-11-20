import { getEnv } from '../env';
import { ValidationError } from '../errors';
import { createFieldCipher, keyringFromString, type FieldCipher } from './field-cipher';

/** Classes of sensitive data. Each has a reveal permission `sensitive.<kind>.reveal`. */
export const sensitiveKinds = [
  'aadhaar',
  'pan',
  'bank_account',
  'salary',
  'uan',
  'esic',
] as const;
export type SensitiveKind = (typeof sensitiveKinds)[number];

export function revealPermission(kind: SensitiveKind): string {
  return `sensitive.${kind}.reveal`;
}

/** Canonical form used for blind indexes and validation. */
export function normalizeSensitive(kind: SensitiveKind, value: string): string {
  switch (kind) {
    case 'aadhaar':
      return value.replace(/[\s-]/g, '');
    case 'pan':
      return value.replace(/\s/g, '').toUpperCase();
    case 'bank_account':
      return value.replace(/[\s-]/g, '').toUpperCase();
    case 'uan':
    case 'esic':
      return value.replace(/[\s-]/g, '');
    case 'salary':
      return value.trim();
  }
}

// Verhoeff checksum tables (Aadhaar's last digit).
const verhoeffD = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const verhoeffP = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

function verhoeffValid(digits: string): boolean {
  let c = 0;
  const reversed = [...digits].reverse();
  for (let i = 0; i < reversed.length; i++) {
    c = verhoeffD[c]![verhoeffP[i % 8]![Number(reversed[i])]!]!;
  }
  return c === 0;
}

/** Format check on the normalised value (Aadhaar includes the Verhoeff checksum). */
export function isValidSensitive(kind: SensitiveKind, normalized: string): boolean {
  switch (kind) {
    case 'aadhaar':
      return /^[2-9]\d{11}$/.test(normalized) && verhoeffValid(normalized);
    case 'pan':
      return /^[A-Z]{5}\d{4}[A-Z]$/.test(normalized);
    case 'bank_account':
      return /^[0-9A-Z]{6,20}$/.test(normalized);
    // Universal Account Number: 12 digits. ESIC insurance number: 10 digits.
    case 'uan':
      return /^\d{12}$/.test(normalized);
    case 'esic':
      return /^\d{10}$/.test(normalized);
    case 'salary':
      return /^\d+$/.test(normalized);
  }
}

/** Masked display value built from the stored last four characters. */
export function maskSensitive(kind: SensitiveKind, last4: string | null | undefined): string {
  if (kind === 'salary' || !last4) return '••••••';
  switch (kind) {
    case 'aadhaar':
      return `XXXX XXXX ${last4}`;
    case 'pan':
      return `XXXXXX${last4}`;
    case 'bank_account':
      return `XXXXXX${last4}`;
    case 'uan':
    case 'esic':
      return `XXXXXXXX${last4}`;
  }
}

export interface SealedValue {
  /** Encrypted envelope for the `*_enc` column. */
  enc: string;
  /** Blind index for the `*_bidx` column. */
  bidx: string;
  /** Last four characters for the `*_last4` column (empty for salary). */
  last4: string;
}

/**
 * Validates, normalises and encrypts a sensitive value for storage. `purpose` names the column
 * (`<table>.<field>`) and must be passed again to decrypt.
 */
export async function sealSensitive(
  cipher: FieldCipher,
  input: { orgId: string; kind: SensitiveKind; purpose: string; value: string },
): Promise<SealedValue> {
  const normalized = normalizeSensitive(input.kind, input.value);
  if (!isValidSensitive(input.kind, normalized)) {
    throw new ValidationError(`errors.core.sensitive.invalid.${input.kind}`);
  }
  return {
    enc: await cipher.encrypt(normalized, { orgId: input.orgId, purpose: input.purpose }),
    bidx: cipher.blindIndex(normalized, { orgId: input.orgId, kind: input.kind }),
    last4: input.kind === 'salary' ? '' : normalized.slice(-4),
  };
}

/** Blind index of a raw value, for lookups such as "is this PAN already on file?". */
export function blindIndexOf(
  cipher: FieldCipher,
  input: { orgId: string; kind: SensitiveKind; value: string },
): string {
  return cipher.blindIndex(normalizeSensitive(input.kind, input.value), {
    orgId: input.orgId,
    kind: input.kind,
  });
}

let cachedCipher: FieldCipher | undefined;

/** Process-wide cipher built from FIELD_ENCRYPTION_KEYS and BLIND_INDEX_KEY. */
export function getFieldCipher(): FieldCipher {
  if (!cachedCipher) {
    const env = getEnv();
    cachedCipher = createFieldCipher({
      keys: keyringFromString(env.FIELD_ENCRYPTION_KEYS),
      blindIndexKey: Buffer.from(env.BLIND_INDEX_KEY, 'base64'),
    });
  }
  return cachedCipher;
}

/** Replaces the process-wide cipher (tests, or a KMS-backed cipher at startup). */
export function setFieldCipher(cipher: FieldCipher | undefined): void {
  cachedCipher = cipher;
}
