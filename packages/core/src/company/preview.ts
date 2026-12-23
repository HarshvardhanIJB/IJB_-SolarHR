import { maskSensitive } from '../crypto/sensitive';

/*
 * What a change will do, field by field, for the person who approves it and for the audit entry.
 * Identifiers are masked to the last four (PAN, account number); names, bank, IFSC, account holder
 * and registration numbers are shown in full. A GSTIN contains the PAN, so its PAN part is masked
 * the way a PAN is. A field that would be cleared has `after: null`.
 */

export interface FieldChange {
  field: string;
  before: string | null;
  after: string | null;
}

export const asText = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null;
  if (Array.isArray(value)) return value.length === 0 ? null : value.join(', ');
  return String(value);
};

/** A registration number as it is shown: in full, except the PAN inside a GSTIN. */
export function maskRegistration(kind: string, number: string | null): string | null {
  if (!number) return null;
  if (kind === 'gst' && /^\d{2}[A-Z]{5}\d{4}[A-Z]/.test(number)) {
    const pan = number.slice(2, 12);
    return `${number.slice(0, 2)}${maskSensitive('pan', pan.slice(-4))}${number.slice(12)}`;
  }
  return number;
}

export const maskPan = (last4: string | null | undefined) =>
  last4 ? maskSensitive('pan', last4) : null;
export const maskAccount = (last4: string | null | undefined) =>
  last4 ? maskSensitive('bank_account', last4) : null;

/**
 * Fields of `patch` (those that are present, a null meaning cleared) against the same fields of
 * `before`. A field whose value is the same is left out.
 */
export function diffFields(
  before: Record<string, unknown>,
  patch: Record<string, unknown>,
  fields: readonly string[],
): FieldChange[] {
  const out: FieldChange[] = [];
  for (const field of fields) {
    if (!(field in patch) || patch[field] === undefined) continue;
    const was = asText(before[field]);
    const will = asText(patch[field]);
    if (was !== will) out.push({ field, before: was, after: will });
  }
  return out;
}

export interface OpenRegistration {
  kind: string;
  stateCode: string | null;
  registrationNumber: string;
  authority: string | null;
}

export interface OpenBank {
  bankName: string;
  branch: string | null;
  ifsc: string;
  accountName: string;
  accountNumberLast4: string;
}

const registrationField = (kind: string, stateCode: string | null) =>
  `registration.${kind}${stateCode ? `.${stateCode}` : ''}`;

/** The registrations a change gives, against the ones in force (same kind and state). */
export function registrationChanges(
  current: readonly OpenRegistration[],
  given: readonly {
    kind: string;
    stateCode: string | null;
    registrationNumber: string;
    authority?: string | null;
  }[],
): FieldChange[] {
  const out: FieldChange[] = [];
  for (const reg of given) {
    const open = current.find((c) => c.kind === reg.kind && c.stateCode === reg.stateCode);
    const before = maskRegistration(reg.kind, open?.registrationNumber ?? null);
    const after = maskRegistration(reg.kind, reg.registrationNumber);
    if (before !== after) {
      out.push({ field: registrationField(reg.kind, reg.stateCode), before, after });
    }
    const authority = asText(reg.authority);
    if (authority !== null && authority !== asText(open?.authority)) {
      out.push({
        field: `${registrationField(reg.kind, reg.stateCode)}.authority`,
        before: asText(open?.authority),
        after: authority,
      });
    }
  }
  return out;
}

/** A salary bank a change gives, against the one in force. */
export function bankChanges(
  current: OpenBank | null,
  given: {
    bankName: string;
    branch?: string | null;
    ifsc: string;
    accountName: string;
    accountLast4: string;
  },
): FieldChange[] {
  const rows: [string, string | null, string | null][] = [
    ['bank.bankName', asText(current?.bankName), asText(given.bankName)],
    ['bank.branch', asText(current?.branch), asText(given.branch)],
    ['bank.ifsc', asText(current?.ifsc), asText(given.ifsc)],
    ['bank.accountName', asText(current?.accountName), asText(given.accountName)],
    [
      'bank.accountNumber',
      maskAccount(current?.accountNumberLast4),
      maskAccount(given.accountLast4),
    ],
  ];
  return rows
    .filter(([, before, after]) => before !== after)
    .map(([field, before, after]) => ({ field, before, after }));
}

/** The preview as stored in a request's payload, read back (a stored value of the wrong shape is dropped). */
export function previewOf(payload: unknown): FieldChange[] {
  const list = (payload as { preview?: unknown } | null)?.preview;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const row = item as Partial<FieldChange>;
    return typeof row.field === 'string'
      ? [{ field: row.field, before: row.before ?? null, after: row.after ?? null }]
      : [];
  });
}
