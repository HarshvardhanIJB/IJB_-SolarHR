import { pngPixels } from '../pure/png';
import type { RawReading } from '../pure/reading';
import { ReadFailure, type BillReader, type ReaderInput } from './reader';

/*
 * The reader of tests and the demo: no key, no network. A sample bill is a small invented image or
 * PDF that carries a mark (`solarhr-sample:<name>`), written into the picture's pixels for a PNG
 * (`stampPng`) and into its bytes otherwise, and the stand-in answers with that sample's reading. A
 * file without a mark is not one it knows, so it says it could not read it.
 */

export const SAMPLE_MARK = 'solarhr-sample:';

const sure = (value: string, confidence = 0.97) => ({ value, confidence });

/** Invented bills of invented vendors. The amounts, numbers and GSTINs belong to nobody. */
export const SAMPLE_BILLS = {
  /** A clean tax invoice: everything is read with confidence. */
  hotel: {
    vendor: sure('Lakeview Demo Residency'),
    billNumber: sure('LDR/2641'),
    gstin: sure('27AABCD1234E1Z5'),
    categoryCode: sure('LODGING'),
    amount: sure('2360.00'),
    taxableValue: sure('2000.00'),
    cgst: sure('180.00'),
    sgst: sure('180.00'),
  },
  /** A hand-written slip: the vendor is misread and the number is a guess. */
  taxi: {
    vendor: sure('Shree Sai Travles', 0.86),
    billNumber: sure('118', 0.4),
    categoryCode: sure('LOCAL_TRAVEL', 0.9),
    amount: sure('840.00'),
  },
  /** A meal bill. */
  meal: {
    vendor: sure('Annapurna Demo Kitchen'),
    billNumber: sure('AK-5520'),
    categoryCode: sure('MEALS', 0.92),
    amount: sure('315.00'),
  },
} satisfies Record<string, RawReading>;
export type SampleBill = keyof typeof SAMPLE_BILLS;

export function sampleNameIn(bytes: Uint8Array): string | null {
  const text = Buffer.from(pngPixels(bytes) ?? bytes).toString('latin1');
  const found = new RegExp(`${SAMPLE_MARK}([a-z0-9_-]+)`).exec(text);
  return found?.[1] ?? null;
}

export interface StandInReader extends BillReader {
  /** What it was asked to read, in order (media type and size). */
  readonly calls: ReaderInput[];
}

export function createStandInReader(
  options: {
    /** Extra readings by sample name; `date` fills the bill date of any reading without one. */
    bills?: Record<string, RawReading>;
    date?: string;
  } = {},
): StandInReader {
  const bills: Record<string, RawReading> = { ...SAMPLE_BILLS, ...options.bills };
  const calls: ReaderInput[] = [];
  return {
    provider: 'stand_in',
    model: null,
    calls,
    async read(input) {
      calls.push(input);
      const name = sampleNameIn(input.bytes);
      const reading = name ? bills[name] : undefined;
      if (!reading) throw new ReadFailure('unreadable');
      return options.date && !reading.billDate
        ? { ...reading, billDate: sure(options.date) }
        : reading;
    },
  };
}
