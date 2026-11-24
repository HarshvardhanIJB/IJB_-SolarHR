import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from '@solarhr/db/orm';
import { getEnv } from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { createTestDatabase, type TestDatabase } from '@solarhr/db/testing';

const gate = await databaseTestGate();
const packageDir = fileURLToPath(new URL('..', import.meta.url));

const release = (env: Record<string, string>) =>
  spawnSync(process.execPath, ['--import', 'tsx', 'src/release-run.ts'], {
    cwd: packageDir,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'development', DEMO_MODE: 'false', ...env },
    timeout: 120_000,
  });
const lastLine = (text: string) => text.trim().split('\n').at(-1) ?? '';

/** Every early stop of `pnpm release` ends with one plain `[release] STOPPED:` line: what and what to do. */
describe.skipIf(!gate.available)('release step: how it stops', () => {
  let bad: TestDatabase;

  beforeAll(async () => {
    bad = await createTestDatabase(getEnv().DATABASE_URL, { migrate: false });
    // A table the first migration also wants to create: the migration fails.
    await bad.client.db.execute(sql`create table orgs (x int)`);
  }, 60_000);
  afterAll(() => bad?.drop());

  it('configuration: names the variables and what to do', () => {
    const result = release({ NODE_ENV: 'production', WORKER_URL: 'http://:8080' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('WORKER_URL: malformed');
    expect(result.stderr).toContain('Railway reference that did not resolve');
    expect(lastLine(result.stderr)).toMatch(
      /^\[release\] STOPPED: configuration is wrong \(.*WORKER_URL.*\)\. Set those variables on this service's Variables tab and deploy the change$/,
    );
  });

  it('database not reachable: says so and what to check', () => {
    const result = release({ DATABASE_URL: 'postgres://u:p@127.0.0.1:1/none' });
    expect(result.status).toBe(1);
    expect(lastLine(result.stderr)).toMatch(
      /^\[release\] STOPPED: the database cannot be reached\. .*(Postgres service|DATABASE_URL)/,
    );
    expect(result.stderr).not.toContain('u:p@');
  });

  it('a host name that does not resolve: points at the service name', () => {
    const result = release({ DATABASE_URL: 'postgres://u:p@no-such-host.invalid:5432/db' });
    expect(result.status).toBe(1);
    expect(lastLine(result.stderr)).toContain('exact service name shown on the project canvas');
  });

  it('a migration that fails: says so, and that nothing after it ran', () => {
    const result = release({ DATABASE_URL: bad.url });
    expect(result.status).toBe(1);
    expect(lastLine(result.stderr)).toMatch(
      /^\[release\] STOPPED: a database migration failed \(the error is printed just above\)\. Nothing after it ran\./,
    );
    expect(result.stdout).not.toContain('demo mode is off');
  });
});
