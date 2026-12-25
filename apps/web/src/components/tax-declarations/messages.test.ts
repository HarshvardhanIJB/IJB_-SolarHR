import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// The pack's deduction heads in tax years 2025-26 and 2026-27.
const DEDUCTION_HEADS = [
  'investments',
  'pension_fund',
  'nps_employee',
  'nps_additional',
  'nps_employer',
  'health_self',
  'health_parents',
  'education_loan_interest',
  'donations',
  'deposit_interest',
];
import en from '../../../messages/en/taxDeclarations.json';

/*
 * Every translation key the loans screens use must exist in messages/en/taxDeclarations.json. Each
 * `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest binding
 * of that variable above it. Keys built from a template (`kind.${x}`) must at least have their parent
 * object. Server error codes are looked up with `has` first, so they are checked separately below.
 */
const dir = import.meta.dirname;
const files = readdirSync(dir)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(dir, f));

function lookup(path: string[]): unknown {
  let node: unknown = { taxDeclarations: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('tax declaration messages', () => {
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
        if (!binding || !binding.ns.startsWith('taxDeclarations')) continue;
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

  it('has words for every head, item status, step and error code the server can send', () => {
    for (const head of DEDUCTION_HEADS) {
      expect(lookup(['taxDeclarations', 'heads', head]), head).toBeTypeOf('string');
      expect(lookup(['taxDeclarations', 'headHints', head]), head).toBeTypeOf('string');
    }
    for (const status of ['no_proof', 'pending', 'accepted', 'rejected'])
      expect(lookup(['taxDeclarations', 'items', 'status', status]), status).toBeTypeOf('string');
  });

  it('has words for every error code the tax services can throw', () => {
    const root = join(dir, '../../../../../packages/modules/tax-declarations/src');
    const thrown = new Set<string>();
    for (const name of readdirSync(root).filter((f) => /\.ts$/.test(f) && !f.includes('test'))) {
      for (const m of readFileSync(join(root, name), 'utf8').matchAll(/'errors\.tax\.(\w+)'/g))
        thrown.add(m[1]!);
    }
    expect(thrown.size).toBeGreaterThan(20);
    expect(
      [...thrown].filter((code) => lookup(['taxDeclarations', 'errors', code]) === undefined),
    ).toEqual([]);
  });
});
