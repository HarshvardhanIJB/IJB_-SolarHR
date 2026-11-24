import { describe, expect, it } from 'vitest';
import { checkConfig, formatConfigProblems } from './config-check';

const KEY = 'tCS9NvKXLackOtyct/Ub87zatJyR6D/tda3YuWIF6U0=';
const good = {
  NODE_ENV: 'production',
  APP_URL: 'https://site.example',
  DATABASE_URL: 'postgres://u:p@db.internal:5432/app',
  S3_ENDPOINT: 'https://bucket.example',
  S3_REGION: 'auto',
  S3_BUCKET: 'bucket-1',
  S3_ACCESS_KEY_ID: 'AKIAEXAMPLE',
  S3_SECRET_ACCESS_KEY: 'secret-secret-secret',
  S3_FORCE_PATH_STYLE: 'false',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  AUTH_ORG_SLUG: 'demo',
  FIELD_ENCRYPTION_KEYS: `k1:${KEY}`,
  BLIND_INDEX_KEY: 'y'.repeat(44),
};
const names = (source: Record<string, string | undefined>) =>
  checkConfig(source).map((p) => p.name);

describe('configuration check', () => {
  it('finds nothing wrong with a complete production configuration', () => {
    expect(checkConfig(good)).toEqual([]);
  });

  it('lists every missing variable by name when a production deployment has none', () => {
    const found = checkConfig({ NODE_ENV: 'production' });
    expect(found.map((p) => p.name)).toEqual(
      expect.arrayContaining([
        'APP_URL',
        'DATABASE_URL',
        'S3_BUCKET',
        'BETTER_AUTH_SECRET',
        'FIELD_ENCRYPTION_KEYS',
        'BLIND_INDEX_KEY',
      ]),
    );
    expect(found.every((p) => p.kind === 'missing')).toBe(true);
  });

  it('development has defaults, so an empty environment is fine there', () => {
    expect(checkConfig({})).toEqual([]);
  });

  it('names a malformed FIELD_ENCRYPTION_KEYS with the expected shape and never its value', () => {
    const secret = 'SUPERSECRETVALUE123';
    for (const value of [
      `"k1:${KEY}"`,
      `k1:${KEY}"`,
      `k1:${secret}`,
      `${secret}`,
      `k1:${KEY.slice(0, 20)}`,
    ]) {
      const found = checkConfig({ ...good, FIELD_ENCRYPTION_KEYS: value });
      const problem = found.find((p) => p.name === 'FIELD_ENCRYPTION_KEYS');
      expect(problem, value).toBeDefined();
      expect(problem!.kind).toBe('malformed');
      expect(problem!.expected).toContain('keyId:base64key');
      const block = formatConfigProblems(found, 'web app');
      expect(block).not.toContain(secret);
      expect(block).not.toContain(KEY);
      expect(block).toContain('FIELD_ENCRYPTION_KEYS');
    }
  });

  it('spots a reference that was not filled in (a missing $), and a stray quote, in any variable', () => {
    const missingDollar = checkConfig({ ...good, DATABASE_URL: '{{Postgres.DATABASE_URL}}' });
    expect(names({ ...good, DATABASE_URL: '${{Postgres.DATABASE_URL}}' })).toContain(
      'DATABASE_URL',
    );
    expect(missingDollar.map((p) => p.name)).toContain('DATABASE_URL'); // not a postgres:// address
    expect(names({ ...good, APP_URL: '"https://site.example"' })).toContain('APP_URL');
    const unresolved = checkConfig({ ...good, S3_BUCKET: 'a${{Bucket.BUCKET}}' }).find(
      (p) => p.name === 'S3_BUCKET',
    );
    expect(unresolved?.expected).toContain('Railway reference that did not resolve');
  });

  it('says in words when a value looks like a Railway reference that did not resolve', () => {
    for (const [name, value] of [
      ['WORKER_URL', 'http://:8080'],
      ['WORKER_URL', 'http://undefined:8080'],
      ['WORKER_URL', 'http://{{worker.RAILWAY_PRIVATE_DOMAIN}}:8080'],
      ['APP_URL', 'https://undefined.up.railway.app'],
      ['APP_URL', 'https:///'],
      ['DATABASE_URL', 'postgres://user:pw@:5432/db'],
    ] as const) {
      const problem = checkConfig({
        ...good,
        WORKER_WAKE_TOKEN: 'w'.repeat(24),
        [name]: value,
      }).find((p) => p.name === name);
      expect(problem, `${name}=${value}`).toBeDefined();
      expect(problem!.expected).toContain('Railway reference that did not resolve');
      expect(problem!.expected).toContain('exactly the name shown on the project canvas');
    }
    // A good literal address is fine.
    expect(
      checkConfig({
        ...good,
        WORKER_WAKE_TOKEN: 'w'.repeat(24),
        WORKER_URL: 'http://worker.railway.internal:8080',
      }),
    ).toEqual([]);
  });

  it('checks the rules that span variables, and the other optional ones when present', () => {
    expect(names({ ...good, QUIET_WHEN_IDLE: 'true' })).toContain('WORKER_WAKE_TOKEN');
    expect(names({ ...good, SITE_PASSWORD: 'short' })).toContain('SITE_PASSWORD');
    expect(names({ ...good, DEMO_MODE: 'yes' })).toContain('DEMO_MODE');
  });

  it('prints one plain block with what to do', () => {
    const block = formatConfigProblems(checkConfig({ NODE_ENV: 'production' }), 'worker');
    expect(block).toContain('SolarHR worker cannot start: configuration problem');
    expect(block).toContain("set them on this service's Variables tab and deploy the change");
    expect(block).not.toMatch(/\bat .*\(.*:\d+:\d+\)/); // no stack trace
  });
});
