import type * as S3Sdk from '@aws-sdk/client-s3';
import type { S3Client } from '@aws-sdk/client-s3';
import { getEnv } from '../env';
import type { ObjectStore, ObjectUpload, StreamingObjectStore } from './store';

/*
 * S3-compatible store (MinIO in development). The AWS SDK is loaded on first use, so importing
 * this module (or anything that imports it) does not pull the SDK into a bundle by itself.
 */

export interface S3StoreConfig {
  endpoint: string;
  /** Endpoint written into signed URLs when browsers reach storage by another address. */
  publicEndpoint?: string | undefined;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  /** Prepended to every key (tests use a unique prefix and clean up under it). */
  keyPrefix?: string;
}

function isNotFound(error: unknown): boolean {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404;
}

export function createS3ObjectStore(config: S3StoreConfig): StreamingObjectStore & {
  /** Removes every object under the store's prefix (test cleanup). */
  deletePrefix(): Promise<void>;
} {
  const prefix = config.keyPrefix ?? '';
  const full = (key: string) => `${prefix}${key}`;
  let clients: Promise<{ internal: S3Client; signing: S3Client; sdk: typeof S3Sdk }> | undefined;

  const load = () =>
    (clients ??= (async () => {
      const sdk = await import('@aws-sdk/client-s3');
      const base = {
        region: config.region,
        credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
        forcePathStyle: config.forcePathStyle,
        // Checksums are added by the SDK only when an operation requires them.
        requestChecksumCalculation: 'WHEN_REQUIRED' as const,
        responseChecksumValidation: 'WHEN_REQUIRED' as const,
      };
      return {
        sdk,
        internal: new sdk.S3Client({ ...base, endpoint: config.endpoint }),
        signing: new sdk.S3Client({ ...base, endpoint: config.publicEndpoint ?? config.endpoint }),
      };
    })());

  return {
    async put(key, bytes, options) {
      const { sdk, internal } = await load();
      await internal.send(
        new sdk.PutObjectCommand({
          Bucket: config.bucket,
          Key: full(key),
          Body: bytes,
          ContentType: options.contentType,
        }),
      );
    },
    async get(key) {
      const { sdk, internal } = await load();
      try {
        const result = await internal.send(
          new sdk.GetObjectCommand({ Bucket: config.bucket, Key: full(key) }),
        );
        return Buffer.from(await result.Body!.transformToByteArray());
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    async head(key) {
      const { sdk, internal } = await load();
      try {
        const result = await internal.send(
          new sdk.HeadObjectCommand({ Bucket: config.bucket, Key: full(key) }),
        );
        return { size: result.ContentLength ?? 0 };
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    async delete(key) {
      const { sdk, internal } = await load();
      await internal.send(new sdk.DeleteObjectCommand({ Bucket: config.bucket, Key: full(key) }));
    },
    async startUpload(key, options, partSize = 8 * 1024 * 1024): Promise<ObjectUpload> {
      // S3 multipart: parts of at least 5 MiB (the last may be smaller), up to 10 000 of them, so the
      // length need not be known; only one part is ever held in memory.
      const size = Math.max(5 * 1024 * 1024, partSize);
      const { sdk, internal } = await load();
      const created = await internal.send(
        new sdk.CreateMultipartUploadCommand({
          Bucket: config.bucket,
          Key: full(key),
          ContentType: options.contentType,
        }),
      );
      const uploadId = created.UploadId!;
      const parts: { ETag: string; PartNumber: number }[] = [];
      let held: Buffer[] = [];
      let heldBytes = 0;
      const sendPart = async () => {
        const body = Buffer.concat(held);
        held = [];
        heldBytes = 0;
        const number = parts.length + 1;
        const done = await internal.send(
          new sdk.UploadPartCommand({
            Bucket: config.bucket,
            Key: full(key),
            UploadId: uploadId,
            PartNumber: number,
            Body: body,
          }),
        );
        parts.push({ ETag: done.ETag!, PartNumber: number });
      };
      return {
        async write(chunk) {
          held.push(chunk);
          heldBytes += chunk.length;
          if (heldBytes >= size) await sendPart();
        },
        async complete() {
          if (heldBytes > 0 || parts.length === 0) await sendPart();
          await internal.send(
            new sdk.CompleteMultipartUploadCommand({
              Bucket: config.bucket,
              Key: full(key),
              UploadId: uploadId,
              MultipartUpload: { Parts: parts },
            }),
          );
        },
        async abort() {
          held = [];
          await internal
            .send(
              new sdk.AbortMultipartUploadCommand({
                Bucket: config.bucket,
                Key: full(key),
                UploadId: uploadId,
              }),
            )
            .catch(() => undefined);
        },
      };
    },
    async abortStaleUploads(searchPrefix, olderThan) {
      const { sdk, internal } = await load();
      let aborted = 0;
      let keyMarker: string | undefined;
      let uploadIdMarker: string | undefined;
      do {
        const page = await internal.send(
          new sdk.ListMultipartUploadsCommand({
            Bucket: config.bucket,
            Prefix: full(searchPrefix),
            KeyMarker: keyMarker,
            UploadIdMarker: uploadIdMarker,
          }),
        );
        for (const upload of page.Uploads ?? []) {
          if (upload.Initiated && upload.Initiated < olderThan && upload.Key && upload.UploadId) {
            await internal.send(
              new sdk.AbortMultipartUploadCommand({
                Bucket: config.bucket,
                Key: upload.Key,
                UploadId: upload.UploadId,
              }),
            );
            aborted += 1;
          }
        }
        keyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
        uploadIdMarker = page.IsTruncated ? page.NextUploadIdMarker : undefined;
      } while (keyMarker || uploadIdMarker);
      return aborted;
    },
    async getStream(key) {
      const { sdk, internal } = await load();
      try {
        const result = await internal.send(
          new sdk.GetObjectCommand({ Bucket: config.bucket, Key: full(key) }),
        );
        const body = result.Body as unknown as AsyncIterable<Uint8Array>;
        return (async function* () {
          for await (const piece of body) yield Buffer.from(piece);
        })();
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    async presignGet(key, options) {
      const { sdk, signing } = await load();
      const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner');
      const safeName = options.fileName.replace(/[^\w.\- ]/g, '_');
      return getSignedUrl(
        signing,
        new sdk.GetObjectCommand({
          Bucket: config.bucket,
          Key: full(key),
          ResponseContentType: options.contentType,
          ResponseContentDisposition: `attachment; filename="${safeName}"`,
          ...(options.noStore ? { ResponseCacheControl: 'no-store' } : {}),
        }),
        { expiresIn: options.expiresInSeconds },
      );
    },
    async presignPut(key, options) {
      const { sdk, signing } = await load();
      const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner');
      return getSignedUrl(
        signing,
        new sdk.PutObjectCommand({
          Bucket: config.bucket,
          Key: full(key),
          ContentType: options.contentType,
          ContentLength: options.contentLength,
        }),
        {
          expiresIn: options.expiresInSeconds,
          // Content-Type and Content-Length are part of the signature: the client cannot change them.
          signableHeaders: new Set(['content-type', 'content-length']),
        },
      );
    },
    async deletePrefix() {
      const { sdk, internal } = await load();
      let token: string | undefined;
      do {
        const page = await internal.send(
          new sdk.ListObjectsV2Command({
            Bucket: config.bucket,
            Prefix: prefix,
            ContinuationToken: token,
          }),
        );
        for (const object of page.Contents ?? []) {
          await internal.send(
            new sdk.DeleteObjectCommand({ Bucket: config.bucket, Key: object.Key! }),
          );
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
    },
  };
}

let current: ObjectStore | undefined;

/** The process-wide store, built from the environment on first use. */
export function getObjectStore(): ObjectStore {
  if (!current) {
    const env = getEnv();
    current = createS3ObjectStore({
      endpoint: env.S3_ENDPOINT,
      publicEndpoint: env.S3_PUBLIC_ENDPOINT,
      region: env.S3_REGION,
      bucket: env.S3_BUCKET,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
    });
  }
  return current;
}

/** The process-wide store as a streaming one (the S3 store is; a replacement that is not is refused in words). */
export function getStreamingObjectStore(): StreamingObjectStore {
  const store = getObjectStore();
  if (typeof (store as Partial<StreamingObjectStore>).startUpload !== 'function') {
    throw new Error('The configured object store cannot take a streamed upload.');
  }
  return store as StreamingObjectStore;
}

/** Replaces the process-wide store (tests). Pass undefined to rebuild from the environment. */
export function setObjectStore(store: ObjectStore | undefined): void {
  current = store;
}
