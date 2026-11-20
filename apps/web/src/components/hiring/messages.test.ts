import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/hiring.json';

/*
 * Every translation key the hiring and careers screens use must exist in messages/en/hiring.json.
 * Each `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest
 * binding of that variable above it. Keys built from a template (`status.${x}`) must at least
 * have their parent object. (The compiler checks static keys too; this also covers templates.)
 */
const roots = [
  import.meta.dirname,
  join(import.meta.dirname, '..', 'careers'),
  join(import.meta.dirname, '..', '..', 'app', 'careers'),
  join(import.meta.dirname, '..', '..', 'app', 'careers', '[slug]'),
  join(import.meta.dirname, '..', '..', 'app', 'careers', '[slug]', 'apply'),
];
const files = roots.flatMap((dir) =>
  readdirSync(dir)
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
    .map((f) => join(dir, f)),
);

function lookup(path: string[]): unknown {
  let node: unknown = { hiring: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('hiring messages', () => {
  for (const file of files) {
    it(`${file.split('/src/')[1]} only uses keys that exist`, () => {
      const source = readFileSync(file, 'utf8');
      const bindings = [
        ...source.matchAll(
          /const (\w+) = (?:await )?(?:useTranslations|getTranslations)\('([^']+)'\)/g,
        ),
      ].map((m) => ({ at: m.index ?? 0, name: m[1]!, ns: m[2]! }));
      const missing: string[] = [];
      for (const call of source.matchAll(/(?<![\w.])(\w+)\(\s*(['`])([^'`]+)\2/g)) {
        const at = call.index ?? 0;
        const binding = bindings.filter((b) => b.name === call[1] && b.at < at).pop();
        if (!binding || !binding.ns.startsWith('hiring')) continue;
        const key = call[3]!;
        const dynamic = key.includes('${');
        const path = [
          ...binding.ns.split('.'),
          ...(dynamic
            ? key.slice(0, key.indexOf('${')).replace(/\.$/, '').split('.').filter(Boolean)
            : key.split('.')),
        ];
        if (lookup(path) === undefined) missing.push(`${binding.ns}: ${key}`);
      }
      expect(missing).toEqual([]);
    });
  }
});
