/// <reference types="node" />
/**
 * Purity guard for the engine sources (tests excluded): no clock, randomness, I/O, floats or
 * rounding of its own, and @solarhr/rules as the only workspace dependency. Statutory values are
 * kept out by the golden tests running on a frozen invented book; this scan catches the obvious
 * ways an engine stops being a pure function of its inputs.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dir = fileURLToPath(new URL('..', import.meta.url));
/** Engine sources: src/*.ts and every sub-folder except the tests (WP-35 added src/tax/). */
const files = readdirSync(dir, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts') && !f.startsWith('__tests__'))
  .sort();
const code = (f: string) =>
  readFileSync(`${dir}/${f}`, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

const FORBIDDEN: [string, RegExp][] = [
  ['clock', /\bnew Date\b|\bDate\.now\b|performance\.now/],
  ['random', /Math\.random|crypto\./],
  ['floats', /parseFloat|toFixed|Math\.(round|floor|ceil|trunc)/],
  ['io', /from ['"](node:)?(fs|path|http|https|net|child_process)['"]|\bfetch\(|process\.env/],
  // WP-35: no rupee amounts in engine code (limits, slabs and rebates come from the packs).
  ['money literals', /\b\d{4,}n\b|₹\s*\d/],
];

describe('payroll engine purity', () => {
  it('has engine sources to check, including the tax calculator', () => {
    expect(files.length).toBeGreaterThan(10);
    expect(files).toContain('tax/calculator.ts');
  });
  for (const [what, pattern] of FORBIDDEN) {
    it(`no ${what} in engine code`, () => {
      expect(files.filter((f) => pattern.test(code(f)))).toEqual([]);
    });
  }
  it('depends only on @solarhr/rules (workspace) and zod', () => {
    const pkg = JSON.parse(readFileSync(`${dir}/../package.json`, 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@solarhr/rules', 'zod']);
  });
});
