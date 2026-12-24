import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/engagement.json';

/*
 * Every translation key the engagement screens use exists in messages/en/engagement.json (keys built
 * from a template must at least have their parent), and every error code the module's services can
 * throw has words.
 */
const dir = import.meta.dirname;
const files = readdirSync(dir)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(dir, f));
const moduleSources = join(dir, '../../../../../packages/modules/engagement/src');

function lookup(path: string[]): unknown {
  let node: unknown = { engagement: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('engagement messages', () => {
  for (const file of files) {
    it(`${file.split('/src/')[1]} only uses keys that exist`, () => {
      const source = readFileSync(file, 'utf8');
      const bindings = [...source.matchAll(/const (\w+) = useTranslations\('([^']+)'\)/g)].map(
        (m) => ({ at: m.index ?? 0, name: m[1]!, ns: m[2]! }),
      );
      const missing: string[] = [];
      for (const call of source.matchAll(/(?<![\w.])(\w+)\(\s*(['`])([^'`]+)\2/g)) {
        const binding = bindings.filter((b) => b.name === call[1] && b.at < call.index).pop();
        if (!binding || !binding.ns.startsWith('engagement')) continue;
        const key = call[3]!;
        const path = [
          ...binding.ns.split('.'),
          ...(key.includes('${')
            ? key.slice(0, key.indexOf('${')).replace(/\.$/, '').split('.').filter(Boolean)
            : key.split('.')),
        ];
        if (lookup(path) === undefined) missing.push(`${binding.ns}: ${key}`);
      }
      expect(missing).toEqual([]);
    });
  }

  it('has words for every error the module can throw', () => {
    const codes = new Set(
      readdirSync(moduleSources)
        .filter((f) => f.endsWith('.ts') && !f.includes('.test.'))
        .flatMap((f) => [
          ...readFileSync(join(moduleSources, f), 'utf8').matchAll(/'errors\.engagement\.(\w+)'/g),
        ])
        .map((m) => m[1]!),
    );
    expect(codes.size).toBeGreaterThan(20);
    expect([...codes].filter((code) => !(code in en.errors))).toEqual([]);
  });
});
