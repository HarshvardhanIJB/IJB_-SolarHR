import type { RawReading } from '../pure/reading';

/*
 * A bill reader: given one bill's file and the company's categories, it proposes what the bill
 * says. There are three: none (reading is off and the person types), a stand-in that answers from
 * invented sample bills (tests and the demo), and Claude. A reader is given the image and the
 * category list only: no name, id or company travels with it.
 */

export const READABLE_MEDIA_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;
export type ReadableMediaType = (typeof READABLE_MEDIA_TYPES)[number];

/** Base64 of this stays under the API's per-image limit; larger files are typed by hand. */
export const MAX_READ_BYTES = 7 * 1000 * 1000;

export interface ReaderInput {
  bytes: Uint8Array;
  mediaType: ReadableMediaType;
  categories: readonly { code: string; name: string }[];
}

export interface BillReader {
  readonly provider: 'stand_in' | 'claude';
  readonly model: string | null;
  read(input: ReaderInput, signal: AbortSignal): Promise<RawReading>;
}

/** A reading that did not happen, with a short code for the screen and the log. */
export class ReadFailure extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'ReadFailure';
  }
}

export interface ReaderConfig {
  apiKey: string | null;
  model: string;
}

export const DEFAULT_READER_MODEL = 'claude-opus-5-6';

/** The key and model come from the environment only. */
export function readerConfigFrom(env: Record<string, string | undefined>): ReaderConfig {
  return {
    apiKey: env.ANTHROPIC_API_KEY?.trim() || null,
    model: env.BILL_READER_MODEL?.trim() || DEFAULT_READER_MODEL,
  };
}
