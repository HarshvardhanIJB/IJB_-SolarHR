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
  /** Tell browsers and proxies not to keep a copy of what they fetch. */
  noStore?: boolean;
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

/**
 * An upload whose length is not known in advance (a database dump coming out of pg_dump). Bytes are
 * handed over a piece at a time and held only up to one part; nothing is visible under the key until
 * `complete`, and `abort` leaves nothing behind.
 */
export interface ObjectUpload {
  write(chunk: Buffer): Promise<void>;
  complete(): Promise<void>;
  abort(): Promise<void>;
}

/** An object store that can also take an upload of unknown length and give an object back as a stream. */
export interface StreamingObjectStore extends ObjectStore {
  /** `partSize` is the most this upload holds in memory at once (S3 needs at least 5 MiB; the default is 8 MiB). */
  startUpload(key: string, options: PutOptions, partSize?: number): Promise<ObjectUpload>;
  /** Null when the object does not exist. Reads in pieces, never the whole object at once. */
  getStream(key: string): Promise<AsyncIterable<Buffer> | null>;
  /** Aborts unfinished multipart uploads under `prefix` that were started before `olderThan` (a worker that died mid-upload leaves them). Returns how many. */
  abortStaleUploads(prefix: string, olderThan: Date): Promise<number>;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** In-memory store for unit tests. Signed URLs are `memory://` placeholders. */
export function createMemoryObjectStore(): StreamingObjectStore & {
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
    async startUpload(key, options) {
      const parts: Buffer[] = [];
      return {
        async write(chunk) {
          parts.push(Buffer.from(chunk));
        },
        async complete() {
          objects.set(key, { bytes: Buffer.concat(parts), contentType: options.contentType });
        },
        async abort() {
          parts.length = 0;
        },
      };
    },
    async abortStaleUploads() {
      return 0;
    },
    async getStream(key) {
      const found = objects.get(key);
      if (!found) return null;
      const bytes = found.bytes;
      return (async function* () {
        for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
          yield Buffer.from(bytes.subarray(offset, offset + 64 * 1024));
        }
      })();
    },
    async presignGet(key, options) {
      return `memory://get/${encodeURIComponent(key)}?ttl=${options.expiresInSeconds}`;
    },
    async presignPut(key, options) {
      return `memory://put/${encodeURIComponent(key)}?ttl=${options.expiresInSeconds}`;
    },
  };
}
