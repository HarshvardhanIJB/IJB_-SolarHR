/*
 * The reference a payment carries to the bank and back: `P` + year and month (4) + the run's kind (1) +
 * the run's order among runs of that kind and month (2) + the batch (2) + `-` + the row (4). Every part
 * has a fixed width, so two different payments can never read the same: "P2608R0112-0001" is run 1,
 * batch 12; "P2608R1102-0001" is run 11, batch 2. 15 characters, short enough for the narrowest layout.
 */

export const REFERENCE_KIND_LETTER = { regular: 'R', supplementary: 'S', off_cycle: 'O' } as const;
export const REFERENCE_MAX = 99;
/** The most rows one run's files can name (the row part has four digits). */
export const REFERENCE_ROWS_MAX = 9999;
/**
 * Where the run's ordinal sits in a reference, as the database counts (1-based `substring`): the
 * ordinal a run's first file used is read back from its own payments, so it never changes.
 */
export const REFERENCE_ORDINAL_AT = { start: 7, length: 2 } as const;

export function paymentReference(input: {
  /** First day of the pay period (YYYY-MM-DD). */
  periodFrom: string;
  kind: keyof typeof REFERENCE_KIND_LETTER;
  /** 1-based order of the run among the organisation's runs (every pay group) of its kind and month. */
  ordinal: number;
  batch: number;
  /** 1-based row in the file. */
  sequence: number;
}): string {
  const { periodFrom, kind, ordinal, batch, sequence } = input;
  if (
    ![ordinal, batch].every((n) => Number.isInteger(n) && n >= 1 && n <= REFERENCE_MAX) ||
    !Number.isInteger(sequence) ||
    sequence < 1 ||
    sequence > REFERENCE_ROWS_MAX
  )
    throw new RangeError('A payment reference part is out of range');
  const yymm = `${periodFrom.slice(2, 4)}${periodFrom.slice(5, 7)}`;
  const two = (n: number) => String(n).padStart(2, '0');
  return `P${yymm}${REFERENCE_KIND_LETTER[kind]}${two(ordinal)}${two(batch)}-${String(sequence).padStart(4, '0')}`;
}
