import { isValidSensitive } from '@solarhr/core';
import type { Sealing } from './answers';
import type { AnswerDef } from './model';

/*
 * What a written value looks like, for a company question nobody declared to hold a sealed number.
 * Only shapes that identify themselves seal: a company's answers are full of other long numbers
 * (offer references, staff codes, licences, telephones, pincodes), and those print. Server only.
 */

/** A PAN run together, or spaced in capitals; and a GSTIN, which carries one. */
const PAN = [
  /\b[A-Z]{5}\d{4}[A-Z]\b/i,
  /\b[A-Z]{5}[ ./-]?\d{4}[ ./-]?[A-Z]\b/,
  /\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]{3}\b/i,
];
const IFSC = /\b[A-Z]{4}0[A-Z\d]{6}\b/i;
const SAYS_ACCOUNT = /\ba\s*\/\s*c(?![a-z])|\baccount\b|\bacct\b/i;
/** Twelve digits in fours, however the fours are separated: an Aadhaar if its check digit holds. */
const TWELVE = /(?<![\d+])\d{4}[^A-Za-z\d]{0,2}\d{4}[^A-Za-z\d]{0,2}\d{4}(?!\d)/g;
/** Dates and international telephone numbers are digits that are nobody's account. */
const NOT_A_NUMBER =
  /\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b|\+\d{1,3}[ -]?\d{5}[ -]?\d{5}\b/g;

/** Whether the value holds a run of 9 to 18 digits, written together or in groups. */
function holdsAccountNumber(value: string): boolean {
  const text = value.replace(NOT_A_NUMBER, ' | ');
  const grouped = text.split(/[,;|\n]|[A-Za-z]+/).map((part) => part.replace(/\D/g, ''));
  return [...(text.match(/\d+/g) ?? []), ...grouped].some(
    (digits) => digits.length >= 9 && digits.length <= 18,
  );
}

/**
 * The kinds of sealed number found in what was written. A telephone, a date, a count and every
 * other type of question is never sealed for its shape.
 */
export function shapeKinds(def: Pick<AnswerDef, 'type' | 'label'>, value: string): Sealing[] {
  if (def.type !== 'text' && def.type !== 'multiline') return [];
  const kinds = new Set<Sealing>();
  if (PAN.some((pattern) => pattern.test(value))) kinds.add('pan');
  const twelves = value.match(TWELVE) ?? [];
  if (twelves.some((found) => isValidSensitive('aadhaar', found.replace(/\D/g, ''))))
    kinds.add('aadhaar');
  const ifsc = IFSC.test(value);
  if (
    ifsc ||
    ((SAYS_ACCOUNT.test(def.label) || SAYS_ACCOUNT.test(value)) && holdsAccountNumber(value))
  )
    kinds.add('bank_account');
  return [...kinds];
}

export const shapeSealed = (
  def: Pick<AnswerDef, 'type' | 'label'>,
  value: string,
): Sealing | null => shapeKinds(def, value)[0] ?? null;
