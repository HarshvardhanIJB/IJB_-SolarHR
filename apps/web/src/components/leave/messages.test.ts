import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/leave.json';
import { LEAVE_CATEGORIES } from '../../../../../packages/modules/leave/src/constants';

/*
 * Every translation key the leave screens use must exist in messages/en/leave.json. Each
 * `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest binding
 * of that variable above it. Keys built from a template must at least have their parent object. The
 * explanation codes the services write, the categories and every error code must all have text too.
 */
const files = readdirSync(import.meta.dirname)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(import.meta.dirname, f));

function lookup(path: string[]): unknown {
  let node: unknown = { leave: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('leave messages', () => {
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
        if (!binding || !binding.ns.startsWith('leave')) continue;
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

  it('has text for every leave category and its hint', () => {
    const categories = en.categories as Record<string, string>;
    for (const category of LEAVE_CATEGORIES) {
      expect(categories[category], category).toBeTruthy();
      expect(categories[`${category}Hint`], `${category}Hint`).toBeTruthy();
    }
  });

  it('has an explanation for every code the services write', () => {
    const dir = join(import.meta.dirname, '../../../../../packages/modules/leave/src');
    const sources = [
      ...['accrual.ts', 'compoff.ts', 'ledger.ts', 'requests.ts'].map((f) =>
        readFileSync(join(dir, f), 'utf8'),
      ),
      readFileSync(join(dir, 'pure/accrual.ts'), 'utf8'),
    ].join('\n');
    const codes = new Set([...sources.matchAll(/code: '([a-z_]+\.[a-z_]+)'/g)].map((m) => m[1]!));
    expect(codes.size).toBeGreaterThan(10);
    const explain = en.explain as Record<string, string>;
    for (const code of codes) expect(explain[code.replace('.', '_')], code).toBeTruthy();
  });

  it('has text for every error code the services throw', () => {
    const dir = join(import.meta.dirname, '../../../../../packages/modules/leave/src');
    const errors = en.errors as Record<string, string>;
    const codes = new Set<string>();
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts') && !x.includes('.test.'))) {
      const source = readFileSync(join(dir, f), 'utf8');
      for (const m of source.matchAll(/'errors\.leave\.([A-Za-z]+)'/g)) codes.add(m[1]!);
      for (const m of source.matchAll(/(?:validation|conflict)\('([A-Za-z]+)'/g)) codes.add(m[1]!);
    }
    codes.add('badRange');
    codes.add('badPortions');
    expect(codes.size).toBeGreaterThan(25);
    for (const code of codes) expect(errors[code], code).toBeTruthy();
  });
});
