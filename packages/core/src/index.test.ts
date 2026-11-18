import { describe, expect, it } from 'vitest';
import { packageName, parseEnv } from './index';

describe('@solarhr/core', () => {
  it('loads', () => {
    expect(packageName).toBe('@solarhr/core');
  });
});

describe('parseEnv', () => {
  it('applies development defaults', () => {
    const env = parseEnv({ NODE_ENV: 'development' });
    expect(env.DATABASE_URL).toContain('localhost:5433');
    expect(env.S3_FORCE_PATH_STYLE).toBe(true);
  });

  it('does not apply defaults in production', () => {
    expect(() => parseEnv({ NODE_ENV: 'production' })).toThrow(/Invalid environment/);
  });

  it('rejects a malformed DATABASE_URL', () => {
    expect(() => parseEnv({ DATABASE_URL: 'mysql://nope' })).toThrow(/DATABASE_URL/);
  });

  it('treats empty values as unset', () => {
    expect(parseEnv({ DATABASE_URL: '' }).DATABASE_URL).toContain('postgres://');
  });
});
