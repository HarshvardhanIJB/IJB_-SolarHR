import { z } from 'zod';

/** What is written next to every dump: enough to check a restore without trusting the dump itself. */
export const manifestSchema = z.object({
  format: z.literal(1),
  runId: z.string(),
  createdAt: z.string(),
  serverMajor: z.number().int(),
  migrationLevel: z.object({ count: z.number().int(), lastHash: z.string().nullable() }),
  /** Row count of every table of the `public` schema, taken in the snapshot the dump used. */
  tables: z.record(z.string(), z.number().int().nonnegative()),
  audit: z.object({
    rows: z.number().int(),
    minSeq: z.string().nullable(),
    maxSeq: z.string().nullable(),
  }),
  dump: z.object({
    objectKey: z.string(),
    sizeBytes: z.number().int(),
    checksum: z.string(),
    plainBytes: z.number().int(),
  }),
  /** The id of the key in the keyring that sealed the dump, and a short fingerprint of that key. */
  keyId: z.string(),
  keyFingerprint: z.string(),
  /** The database role the site connected as when the dump was made: a restore on a new server needs a role of that name, because the dump's default privileges name it. */
  ownerRole: z.string().optional(),
  documents: z.object({
    objects: z.number().int(),
    totalBytes: z.number(),
    copiedToSecond: z.number().int(),
    missing: z.number().int(),
  }),
});
export type BackupManifest = z.infer<typeof manifestSchema>;

export interface RestoreCheck {
  /** Stable name: `migration_level`, `tables`, `field_decrypt`, `audit_trail`, ... */
  name: string;
  status: 'ok' | 'failed' | 'skipped';
  /** One plain sentence. */
  detail: string;
}
