import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import learning from '../../../messages/en/learning.json';

/*
 * Every translation key the learning screens use must exist, and every error code the module's
 * services throw must have words. Each `useTranslations('ns')` binds a variable; a call `t('key')`
 * is checked against the latest binding of that variable above it (a templated key up to its
 * first placeholder).
 */
const messages: Record<string, unknown> = { learning };

function lookup(path: string[]): unknown {
  let node: unknown = messages;
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const files = readdirSync(import.meta.dirname)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(import.meta.dirname, f));
const moduleSrc = join(import.meta.dirname, '../../../../../packages/modules/learning/src');

describe('learning messages', () => {
  for (const file of files) {
    it(`${file.split('/src/')[1]} only uses keys that exist`, () => {
      const source = readFileSync(file, 'utf8');
      const bindings = [...source.matchAll(/const (\w+) = useTranslations\('([^']+)'\)/g)].map(
        (m) => ({ at: m.index ?? 0, name: m[1]!, ns: m[2]! }),
      );
      const missing: string[] = [];
      for (const call of source.matchAll(/(?<![\w.])(\w+)\(\s*(['`])([^'`\n]+)\2/g)) {
        const binding = bindings.filter((b) => b.name === call[1] && b.at < call.index!).pop();
        if (!binding?.ns.startsWith('learning')) continue;
        const key = call[3]!;
        const path = [...binding.ns.split('.'), ...key.split('${')[0]!.split('.').filter(Boolean)];
        if (lookup(path) === undefined) missing.push(`${binding.ns}: ${key}`);
      }
      expect(missing).toEqual([]);
    });
  }

  it('has text for every error code the services throw', () => {
    const codes = new Set<string>();
    for (const file of readdirSync(moduleSrc).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    )) {
      const source = readFileSync(join(moduleSrc, file), 'utf8');
      for (const m of source.matchAll(/'errors\.(learning\.[A-Za-z]+)'/g)) {
        codes.add(m[1]!.replace(/\./g, '_'));
      }
    }
    expect(codes.size).toBeGreaterThan(30);
    const errors = learning.errors as Record<string, unknown>;
    expect([...codes].filter((code) => typeof errors[code] !== 'string')).toEqual([]);
  });
});
