import { createHash } from 'node:crypto';

/*
 * Object storage behind a small interface. Production and development use S3-compatible storage
 * (`createS3ObjectStore`); unit tests may use `createMemoryObjectStore`. Keys never leave the
 * server: clients only ever see short-lived signed URLs issued after a permission check.
 */

export interface PutOptions {
  contentType: string;
}

export interface PresignGetOptions {
  expiresInSeconds: number;
  /** Suggested download name (sent as Content-Disposition). */
  fileName: string;
  contentType: string;
}

export interface PresignPutOptions {
  expiresInSeconds: number;
  contentType: string;
  /** Exact size the client must send; the signature covers it. */
  contentLength: number;
}

export interface ObjectStore {
  put(key: string, bytes: Uint8Array, options: PutOptions): Promise<void>;
  /** Null when the object does not exist. */
  get(key: string): Promise<Buffer | null>;
  head(key: string): Promise<{ size: number } | null>;
  delete(key: string): Promise<void>;
  presignGet(key: string, options: PresignGetOptions): Promise<string>;
  presignPut(key: string, options: PresignPutOptions): Promise<string>;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** In-memory store for unit tests. Signed URLs are `memory://` placeholders. */
export function createMemoryObjectStore(): ObjectStore & {
  objects: Map<string, { bytes: Buffer; contentType: string }>;
} {
  const objects = new Map<string, { bytes: Buffer; contentType: string }>();
  return {
    objects,
    async put(key, bytes, options) {
      objects.set(key, { bytes: Buffer.from(bytes), contentType: options.contentType });
    },
    async get(key) {
      const found = objects.get(key);
      return found ? Buffer.from(found.bytes) : null;
    },
    async head(key) {
      const found = objects.get(key);
      return found ? { size: found.bytes.length } : null;
    },
    async delete(key) {
      objects.delete(key);
    },
    async presignGet(key, options) {
      return `memory://get/${encodeURIComponent(key)}?ttl=${options.expiresInSeconds}`;
    },
    async presignPut(key, options) {
      return `memory://put/${encodeURIComponent(key)}?ttl=${options.expiresInSeconds}`;
    },
  };
}
