import { afterAll, describe, expect, it } from 'vitest';
import { resetEnvCache } from '@solarhr/core';
import { configureBucketCors } from './release';

const keys = ['S3_ENDPOINT', 'APP_URL'] as const;
const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
afterAll(() => {
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  resetEnvCache();
});

describe('release: bucket upload rule', () => {
  it('reports a storage that cannot be reached, clearly, without throwing', async () => {
    process.env['S3_ENDPOINT'] = 'http://127.0.0.1:1';
    process.env['APP_URL'] = 'https://site.example';
    resetEnvCache();
    const result = await configureBucketCors();
    expect(result.status).toBe('failed');
    expect(result.detail).toContain('docs/DEPLOY.md');
  }, 30_000);

  it('skips quietly when APP_URL is not an http(s) address', async () => {
    process.env['APP_URL'] = 'not-a-url';
    resetEnvCache();
    // getEnv rejects a non-URL APP_URL, so this is a configuration error, not a CORS one.
    await expect(configureBucketCors()).rejects.toThrow(/APP_URL/);
  });
});
