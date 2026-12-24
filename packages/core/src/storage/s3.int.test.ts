import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestObjectStore, type TestObjectStore } from './testing';
import { getEnv } from '../env';
import type { StreamingObjectStore } from './store';

/*
 * Contract of the object store against the real MinIO container: put/get/head/delete, signed URLs
 * that work for exactly what was signed, and cleanup. Skipped (with TEST_REQUIRE_STORAGE unset)
 * when MinIO is not running.
 */

const probe = await createTestObjectStore();
const available = probe.kind === 's3';
await probe.cleanup();

describe.skipIf(!available)('S3-compatible storage (MinIO)', () => {
  let storage: TestObjectStore;
  beforeAll(async () => {
    storage = await createTestObjectStore();
    expect(storage.kind).toBe('s3');
    expect(getEnv().S3_ENDPOINT).toContain('localhost');
  });
  afterAll(() => storage?.cleanup());

  it('stores, reads, probes and deletes objects', async () => {
    const key = `contract/${randomUUID()}`;
    expect(await storage.store.get(key)).toBeNull();
    expect(await storage.store.head(key)).toBeNull();
    await storage.store.put(key, Buffer.from('hello'), { contentType: 'text/plain' });
    expect((await storage.store.get(key))!.toString()).toBe('hello');
    expect(await storage.store.head(key)).toEqual({ size: 5 });
    await storage.store.delete(key);
    expect(await storage.store.get(key)).toBeNull();
  });

  it('takes an upload of unknown length in parts and reads it back as a stream; an aborted one leaves nothing', async () => {
    const store = storage.store as StreamingObjectStore;
    const key = `contract/${randomUUID()}`;
    const hash = createHash('sha256');
    const upload = await store.startUpload(
      key,
      { contentType: 'application/octet-stream' },
      5 * 1024 * 1024,
    );
    // 12 MiB in 1 MiB pieces: two full parts and a short last one.
    for (let i = 0; i < 12; i += 1) {
      const piece = randomBytes(1024 * 1024);
      hash.update(piece);
      await upload.write(piece);
    }
    expect(await store.head(key)).toBeNull();
    await upload.complete();
    expect(await store.head(key)).toEqual({ size: 12 * 1024 * 1024 });
    const back = createHash('sha256');
    let pieces = 0;
    for await (const piece of (await store.getStream(key))!) {
      back.update(piece);
      pieces += 1;
    }
    expect(back.digest('hex')).toBe(hash.digest('hex'));
    expect(pieces).toBeGreaterThan(1);
    expect(await store.getStream(`contract/${randomUUID()}`)).toBeNull();
    const gone = `contract/${randomUUID()}`;
    const doomed = await store.startUpload(gone, { contentType: 'text/plain' }, 5 * 1024 * 1024);
    await doomed.write(randomBytes(6 * 1024 * 1024));
    await doomed.abort();
    expect(await store.head(gone)).toBeNull();
    await store.delete(key);
  });

  it('issues short-lived signed URLs that work for exactly what was signed', async () => {
    const key = `contract/${randomUUID()}`;
    const body = Buffer.from('signed upload body');
    const put = await storage.store.presignPut(key, {
      expiresInSeconds: 60,
      contentType: 'text/plain',
      contentLength: body.length,
    });
    expect(put).toContain('X-Amz-Expires=60');
    // A different size than signed is refused by the store.
    const wrongSize = await fetch(put, {
      method: 'PUT',
      body: Buffer.from('longer than the signed length'),
      headers: { 'content-type': 'text/plain' },
    });
    expect(wrongSize.ok).toBe(false);
    // A different content type is refused too.
    const wrongType = await fetch(put, {
      method: 'PUT',
      body,
      headers: { 'content-type': 'text/html' },
    });
    expect(wrongType.ok).toBe(false);
    const ok = await fetch(put, { method: 'PUT', body, headers: { 'content-type': 'text/plain' } });
    expect(ok.ok).toBe(true);

    const get = await storage.store.presignGet(key, {
      expiresInSeconds: 60,
      fileName: 'notes "quoted".txt',
      contentType: 'text/plain',
    });
    const response = await fetch(get);
    expect(response.ok).toBe(true);
    expect(await response.text()).toBe('signed upload body');
    expect(response.headers.get('content-disposition')).toContain('attachment');
    // The URL is bound to its key: nothing else can be read with it.
    const other = get.replace(key, `${key}-other`);
    expect((await fetch(other)).ok).toBe(false);
  });
});
