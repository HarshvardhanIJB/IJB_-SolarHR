import { isDate, parseRupees } from './money';

/*
 * What a bill reader may propose, and what of it is offered to the person. A reader answers in the
 * words on the bill (rupees as decimal text); everything is checked here before it is kept. A value
 * that does not stand up is dropped; a doubtful one is kept as proposed but not filled in.
 */

/** The fields a reader answers with. */
export const READER_FIELDS = [
  'currency',
  'billDate',
  'vendor',
  'billNumber',
  'gstin',
  'categoryCode',
  'amount',
  'taxableValue',
  'cgst',
  'sgst',
  'igst',
  'cess',
] as const;
export type ReaderField = (typeof READER_FIELDS)[number];

export type RawReading = Partial<Record<ReaderField, { value: string; confidence: number }>>;

/** Money is kept as paise digits under the names a bill's line uses. */
const PROPOSED_NAME: Record<ReaderField, string> = {
  currency: 'currency',
  billDate: 'billDate',
  vendor: 'vendor',
  billNumber: 'billNumber',
  gstin: 'gstin',
  categoryCode: 'categoryCode',
  amount: 'amountPaise',
  taxableValue: 'taxableValuePaise',
  cgst: 'cgstPaise',
  sgst: 'sgstPaise',
  igst: 'igstPaise',
  cess: 'cessPaise',
};
const MONEY = new Set<ReaderField>(['amount', 'taxableValue', 'cgst', 'sgst', 'igst', 'cess']);
const TAX_PARTS = [
  'taxableValuePaise',
  'cgstPaise',
  'sgstPaise',
  'igstPaise',
  'cessPaise',
] as const;

/** How a bill says rupees. Anything else named is another currency. */
const RUPEES = new Set(['INR', 'RS', 'RS.', '₹', 'RUPEE', 'RUPEES', 'INDIAN RUPEE']);

/** Below this the field is left empty for the person to type. */
export const OFFER_CONFIDENCE = 0.75;

export const GSTIN_PATTERN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const MAX_PAISE = 100_000_000_000n;

export type Proposed = Record<string, { value: string; confidence: number }>;

function cleanValue(
  field: ReaderField,
  text: string,
  context: { categories: ReadonlySet<string>; today: string },
): string | null {
  const value = text.trim();
  if (!value) return null;
  if (MONEY.has(field)) {
    let paise: bigint;
    try {
      paise = parseRupees(value.replace(/^(₹|rs\.?|inr)\s*/i, ''));
    } catch {
      return null;
    }
    if (paise < 0n || paise > MAX_PAISE || (field === 'amount' && paise === 0n)) return null;
    return paise.toString();
  }
  switch (field) {
    // Kept only when it is not rupees: then it is why the amounts are empty.
    case 'currency':
      return RUPEES.has(value.toUpperCase()) ? null : value.toUpperCase().slice(0, 12);
    case 'billDate': {
      if (!isDate(value) || value > context.today) return null;
      // A day that exists: 31 April does not.
      const real = new Date(`${value}T00:00:00Z`);
      return Number.isNaN(real.getTime()) || real.toISOString().slice(0, 10) !== value
        ? null
        : value;
    }
    case 'gstin': {
      const gstin = value.toUpperCase().replace(/\s+/g, '');
      return GSTIN_PATTERN.test(gstin) ? gstin : null;
    }
    case 'categoryCode':
      return context.categories.has(value) ? value : null;
    case 'vendor':
      return value.length >= 2 ? value.slice(0, 120) : null;
    default:
      return value.slice(0, 60);
  }
}

export function cleanReading(
  raw: RawReading,
  context: { categories: ReadonlySet<string>; today: string },
): Proposed {
  const out: Proposed = {};
  for (const field of READER_FIELDS) {
    const found = raw[field];
    if (!found || typeof found.value !== 'string') continue;
    const value = cleanValue(field, found.value, context);
    if (value === null) continue;
    const confidence = Number.isFinite(found.confidence)
      ? Math.min(1, Math.max(0, found.confidence))
      : 0;
    out[PROPOSED_NAME[field]] = { value, confidence };
  }
  // A claim is in rupees: a figure in another currency is never filled in as if it were.
  if (out.currency) {
    delete out.amountPaise;
    for (const key of TAX_PARTS) delete out[key];
  }
  // Tax parts that add up to more than the bill cannot be right: none of them is offered.
  const total = out.amountPaise ? BigInt(out.amountPaise.value) : null;
  const parts = TAX_PARTS.reduce((sum, key) => sum + BigInt(out[key]?.value ?? '0'), 0n);
  if (total !== null && parts > total) for (const key of TAX_PARTS) delete out[key];
  return out;
}

/** The proposed values sure enough to fill in. */
export function offered(proposed: Proposed): Record<string, string> {
  return Object.fromEntries(
    Object.entries(proposed)
      .filter(([field, v]) => field !== 'currency' && v.confidence >= OFFER_CONFIDENCE)
      .map(([k, v]) => [k, v.value]),
  );
}

export interface Correction {
  field: string;
  proposed: string;
  confirmed: string;
}

/** What the person changed from what was filled in for them. */
export function corrections(
  proposed: Proposed,
  confirmed: Readonly<Record<string, string>>,
): Correction[] {
  return Object.entries(offered(proposed)).flatMap(([field, value]) => {
    // A record that has no such field (a petty cash voucher has no GSTIN) changed nothing of it.
    const now = confirmed[field];
    return now === undefined || now === value ? [] : [{ field, proposed: value, confirmed: now }];
  });
}
