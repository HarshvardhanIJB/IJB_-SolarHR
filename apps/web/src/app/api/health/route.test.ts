import { afterEach, describe, expect, it } from 'vitest';
import { resetEnvCache } from '@solarhr/core';
import { GET } from './route';

const saved = { NODE_ENV: process.env['NODE_ENV'], DATABASE_URL: process.env['DATABASE_URL'] };
const restore = () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else (process.env as Record<string, string>)[key] = value;
  }
  resetEnvCache();
};
afterEach(restore);

describe('health endpoint', () => {
  it('answers healthy with a valid configuration (development defaults)', async () => {
    const response = await GET(new Request('http://localhost/api/health'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it('is not healthy when the configuration is invalid, and names variables, not values', async () => {
    (process.env as Record<string, string>)['NODE_ENV'] = 'production';
    process.env['DATABASE_URL'] = 'not-a-database-address-VALUE9Z';
    resetEnvCache();
    const response = await GET(new Request('http://localhost/api/health'));
    expect(response.status).toBe(503);
    const body = (await response.json()) as { ok: boolean; variables: string[] };
    expect(body.ok).toBe(false);
    expect(body.variables).toContain('DATABASE_URL');
    expect(JSON.stringify(body)).not.toContain('VALUE9Z');
  });
});
