import { randomUUID } from 'node:crypto';
import { getEnv } from '../env';
import { createS3ObjectStore } from './s3';
import { createMemoryObjectStore, type ObjectStore } from './store';

/*
 * Test helper: an object store for tests. Uses the MinIO container when it answers (under a unique
 * key prefix that is deleted afterwards), otherwise an in-memory store. With
 * TEST_REQUIRE_STORAGE=true an unreachable MinIO fails instead of falling back.
 */

export interface TestObjectStore {
  store: ObjectStore;
  kind: 's3' | 'memory';
  /** Deletes every object this store created. */
  cleanup(): Promise<void>;
}

export async function createTestObjectStore(): Promise<TestObjectStore> {
  const env = getEnv();
  const s3 = createS3ObjectStore({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    keyPrefix: `wp04-test/${randomUUID()}/`,
  });
  try {
    await Promise.race([
      s3.head('probe'),
      new Promise((_, reject) => setTimeout(() => reject(new Error('storage timeout')), 3000)),
    ]);
    return { store: s3, kind: 's3', cleanup: () => s3.deletePrefix() };
  } catch (error) {
    if (env.TEST_REQUIRE_STORAGE)
      throw new Error('TEST_REQUIRE_STORAGE=true but storage is unreachable', { cause: error });
    console.warn(
      `Object storage unreachable (${(error as Error).message}): using the in-memory store.`,
    );
    const memory = createMemoryObjectStore();
    return { store: memory, kind: 'memory', cleanup: async () => memory.objects.clear() };
  }
}
