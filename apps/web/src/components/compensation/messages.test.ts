import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/compensation.json';

/*
 * Every translation key the compensation screens use must exist in messages/en/compensation.json.
 * Each `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest
 * binding of that variable above it. Keys built from a template (`status.${x}`) must at least
 * have their parent object; keys that are looked up by `has` first (engine and server codes) are
 * allowed to be missing.
 */
const dir = import.meta.dirname;
const files = readdirSync(dir)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(dir, f));

function lookup(path: string[]): unknown {
  let node: unknown = { compensation: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('compensation messages', () => {
  for (const file of files) {
    it(`${file.split('/src/')[1]} only uses keys that exist`, () => {
      const source = readFileSync(file, 'utf8');
      const bindings = [
        ...source.matchAll(
          /const (\w+) = (?:loose\()?(?:await )?(?:useTranslations|getTranslations)\('([^']+)'\)/g,
        ),
      ].map((m) => ({ at: m.index ?? 0, name: m[1]!, ns: m[2]! }));
      const missing: string[] = [];
      for (const call of source.matchAll(/(?<![\w.])(\w+)\(\s*(['`])([^'`]+)\2/g)) {
        const at = call.index ?? 0;
        const binding = bindings.filter((b) => b.name === call[1] && b.at < at).pop();
        if (!binding || !binding.ns.startsWith('compensation')) continue;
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

  it('has a label for every wage category, allowance and status the screens can show', () => {
    const t = en as Record<string, Record<string, unknown>>;
    for (const category of [
      'basic',
      'da',
      'hra',
      'conveyance',
      'other_allowances',
      'statutory_bonus',
    ])
      expect((t.components!.categories as Record<string, string>)[category]).toBeTruthy();
    for (const key of ['hra', 'conveyance', 'site', 'mobile', 'food', 'vehicle', 'daily']) {
      expect((t.policy!.allowances as Record<string, string>)[key]).toBeTruthy();
      expect((t.exceptions!.allowances as Record<string, string>)[key]).toBeTruthy();
    }
    for (const status of ['draft', 'pending', 'active', 'superseded', 'rejected', 'withdrawn'])
      expect((t.pay!.status as Record<string, string>)[status]).toBeTruthy();
  });
});
