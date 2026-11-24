import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const workerDir = fileURLToPath(new URL('..', import.meta.url));
const root = fileURLToPath(new URL('../../..', import.meta.url));

/** A production environment with nothing set, and one malformed variable that must not be echoed. */
const baseEnv = (extra: Record<string, string>) => ({
  PATH: process.env['PATH'] ?? '',
  NODE_ENV: 'production',
  ...extra,
});

describe('worker start-up with a bad configuration', () => {
  it('prints one plain block naming the variables, exits non-zero, shows no stack and no value', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
      cwd: workerDir,
      encoding: 'utf8',
      env: baseEnv({ FIELD_ENCRYPTION_KEYS: '"k1:NOTAREALKEYVALUE"' }),
      timeout: 60_000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('SolarHR worker cannot start: configuration problem');
    expect(result.stderr).toContain('DATABASE_URL: missing');
    expect(result.stderr).toContain('FIELD_ENCRYPTION_KEYS: malformed');
    expect(result.stderr).not.toContain('NOTAREALKEYVALUE');
    expect(result.stderr).not.toMatch(/\n\s+at /);
  });
});

describe('release step with a bad configuration', () => {
  it('stops before doing anything, with the same block', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/release-run.ts'], {
      cwd: `${root}packages/modules/demo`,
      encoding: 'utf8',
      env: baseEnv({ BLIND_INDEX_KEY: 'short' }),
      timeout: 60_000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('SolarHR release step cannot start: configuration problem');
    expect(result.stderr).toContain('BLIND_INDEX_KEY: malformed');
    expect(result.stdout).not.toContain('migrating');
    // The last line says what stopped it and what to do.
    const last = result.stderr.trim().split('\n').at(-1)!;
    expect(last).toMatch(
      /^\[release\] STOPPED: configuration is wrong \(.*BLIND_INDEX_KEY.*\)\. Set those variables/,
    );
  });
});
