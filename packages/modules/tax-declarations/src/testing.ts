import { withScope, type Actor } from '@solarhr/core';
import type { StreamingObjectStore } from '@solarhr/core/storage';
import type { Database } from '@solarhr/db';
import { completeProofUpload, requestProofUpload } from './proofs';

/*
 * What the database tests share: a proof uploaded the way a browser does it (ask for the signed
 * link, put the file there, confirm), with an in-memory store.
 */

/** The bytes of a minimal PDF: invented, says nothing. */
/** JSON with its ids blanked: a random hex id can spell a word or an amount being looked for. */
export const withoutIds = (json: string): string =>
  json.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, 'id');

export const TEST_PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');

export async function uploadProofForTest(
  db: Database,
  actor: Actor,
  store: StreamingObjectStore,
  input: { taxYear: string; itemKey: string; fileName?: string },
): Promise<string> {
  const ticket = await withScope(db, actor, (s) =>
    requestProofUpload(
      s,
      {
        taxYear: input.taxYear,
        itemKey: input.itemKey,
        fileName: input.fileName ?? 'receipt.pdf',
        mediaType: 'application/pdf',
        sizeBytes: TEST_PDF.length,
      },
      { store },
    ),
  );
  // The in-memory store's link carries the object key.
  const key = decodeURIComponent(new URL(ticket.url).pathname.slice(1));
  await store.put(key, TEST_PDF, { contentType: 'application/pdf' });
  const result = await withScope(db, actor, (s) =>
    completeProofUpload(
      s,
      { taxYear: input.taxYear, itemKey: input.itemKey, intentId: ticket.intentId },
      { store },
    ),
  );
  if (result.status !== 'completed') throw new Error(`Upload rejected: ${result.code}`);
  return result.id;
}
