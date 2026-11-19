import type * as S3Sdk from '@aws-sdk/client-s3';
import type { S3Client } from '@aws-sdk/client-s3';
import { getEnv } from '../env';
import type { ObjectStore } from './store';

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

export function createS3ObjectStore(config: S3StoreConfig): ObjectStore & {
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

/** Replaces the process-wide store (tests). Pass undefined to rebuild from the environment. */
export function setObjectStore(store: ObjectStore | undefined): void {
  current = store;
}
