/*
 * Pure matching of applicants to candidates (REC-07). An exact phone or e-mail is the same person.
 * Near matches become "possible duplicate" suggestions that HR merges or dismisses. No database.
 */

export interface MatchSubject {
  fullName: string;
  /** E.164. */
  phone?: string | null | undefined;
  email?: string | null | undefined;
  location?: string | null | undefined;
}

const HONORIFICS = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'shri', 'smt', 'sri']);

/** Lower case, no accents or punctuation, single spaces, honorifics dropped. */
export function normalizeName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((part) => part && !HONORIFICS.has(part))
    .join(' ');
}

export const normalizeEmail = (email: string | null | undefined): string | null => {
  const text = email?.trim().toLowerCase();
  return text && text.includes('@') ? text : null;
};

/** The address with dots and `+tag` removed from the local part (and Gmail's two domains unified). */
export function looseEmail(email: string): string {
  const at = email.lastIndexOf('@');
  const local = email.slice(0, at).split('+')[0]!.replace(/\./g, '');
  const rawDomain = email.slice(at + 1);
  const domain = rawDomain === 'googlemail.com' ? 'gmail.com' : rawDomain;
  return `${local}@${domain}`;
}

const bigrams = (text: string): Map<string, number> => {
  const grams = new Map<string, number>();
  const padded = ` ${text} `;
  for (let i = 0; i < padded.length - 1; i += 1) {
    const gram = padded.slice(i, i + 2);
    grams.set(gram, (grams.get(gram) ?? 0) + 1);
  }
  return grams;
};

/** 0 to 1: Dice similarity of the names with the words sorted (so "Rao Anil" matches "Anil Rao"). */
export function nameSimilarity(a: string, b: string): number {
  const left = normalizeName(a).split(' ').sort().join(' ');
  const right = normalizeName(b).split(' ').sort().join(' ');
  if (!left || !right) return 0;
  if (left === right) return 1;
  const x = bigrams(left);
  const y = bigrams(right);
  let overlap = 0;
  let total = 0;
  for (const [gram, n] of x) {
    overlap += Math.min(n, y.get(gram) ?? 0);
    total += n;
  }
  for (const n of y.values()) total += n;
  return total === 0 ? 0 : (2 * overlap) / total;
}

const digitsOf = (phone: string) => phone.replace(/\D/g, '');

/** The same number but for one wrong digit. */
function phoneTypo(a: string, b: string): boolean {
  const x = digitsOf(a).slice(-10);
  const y = digitsOf(b).slice(-10);
  if (x.length !== 10 || y.length !== 10 || x === y) return false;
  let wrong = 0;
  for (let i = 0; i < 10; i += 1) if (x[i] !== y[i]) wrong += 1;
  return wrong === 1;
}

const placeKey = (text: string | null | undefined) =>
  (text ?? '').toLowerCase().replace(/[^a-z]/g, '');

/** An exact match on phone or e-mail: the same person for certain. */
export function isSameCandidate(a: MatchSubject, b: MatchSubject): boolean {
  if (a.phone && b.phone && a.phone === b.phone) return true;
  const ea = normalizeEmail(a.email);
  const eb = normalizeEmail(b.email);
  return ea !== null && ea === eb;
}

export type DuplicateReason = 'emailVariant' | 'emailLocal' | 'phoneTypo' | 'nameLocation';

export interface DuplicateSuggestion {
  score: number;
  reason: DuplicateReason;
}

/** Lowest score worth showing to a person. */
export const DUPLICATE_MIN_SCORE = 70;

/** A near match between two different candidates, or null. Exact matches are not suggestions: they are the same candidate. */
export function duplicateSuggestion(a: MatchSubject, b: MatchSubject): DuplicateSuggestion | null {
  if (isSameCandidate(a, b)) return null;
  const similar = nameSimilarity(a.fullName, b.fullName);
  const found: DuplicateSuggestion[] = [];

  const ea = normalizeEmail(a.email);
  const eb = normalizeEmail(b.email);
  if (ea && eb) {
    if (looseEmail(ea) === looseEmail(eb)) found.push({ score: 90, reason: 'emailVariant' });
    else if (ea.split('@')[0] === eb.split('@')[0] && similar >= 0.8) {
      found.push({ score: 75, reason: 'emailLocal' });
    }
  }
  if (a.phone && b.phone && phoneTypo(a.phone, b.phone) && similar >= 0.7) {
    found.push({ score: 85, reason: 'phoneTypo' });
  }
  const placeA = placeKey(a.location);
  if (similar >= 0.92 && placeA && placeA === placeKey(b.location)) {
    found.push({ score: 80, reason: 'nameLocation' });
  }
  const best = found.sort((x, y) => y.score - x.score)[0];
  return best && best.score >= DUPLICATE_MIN_SCORE ? best : null;
}

/** The pair in the stored order (the smaller id first), so one row stands for both directions. */
export function orderedPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}
