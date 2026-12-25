import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCache } from '@solarhr/core';
import { register } from './instrumentation';

const keys = ['NODE_ENV', 'NEXT_RUNTIME', 'DEMO_MODE', 'DATABASE_URL'] as const;
const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k];
    else (process.env as Record<string, string>)[k] = saved[k]!;
  }
  resetEnvCache();
  vi.restoreAllMocks();
});

describe('web start-up configuration check', () => {
  it('prints one block naming the variables and exits non-zero when they are wrong', async () => {
    (process.env as Record<string, string>)['NODE_ENV'] = 'production';
    process.env['NEXT_RUNTIME'] = 'nodejs';
    delete process.env['DATABASE_URL'];
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: string) => void errors.push(String(line)));
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    await expect(register()).rejects.toThrow('exit 1');
    expect(exit).toHaveBeenCalledWith(1);
    expect(errors.join('\n')).toContain('SolarHR web app cannot start: configuration problem');
    expect(errors.join('\n')).toContain('DATABASE_URL: missing');
  });

  it('starts quietly with a valid configuration (development defaults) and demo mode off', async () => {
    process.env['NEXT_RUNTIME'] = 'nodejs';
    delete process.env['DEMO_MODE'];
    await expect(register()).resolves.toBeUndefined();
  });
});

describe('web start-up and the Edge bundle', () => {
  it('reaches Node code only behind a condition the bundler can decide', () => {
    const source = readFileSync(join(import.meta.dirname, 'instrumentation.ts'), 'utf8');
    expect(source).not.toMatch(/^import (?!type )/m);
    expect(source.match(/import\(/g)).toHaveLength(1);
    expect(source).toMatch(
      /if \(process\.env\.NEXT_RUNTIME === 'nodejs'\) \{\s*const \{ registerNode \} = await import\('\.\/instrumentation-node'\);/,
    );
  });
});
