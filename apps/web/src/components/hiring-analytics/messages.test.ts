import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COST_KINDS, OFFER_OUTCOMES, stageKinds } from '@solarhr/module-recruitment/client';
import en from '../../../messages/en/analytics.json';
import { MEASURES } from './measures';

/*
 * Every translation key the analytics screens use must exist in messages/en/analytics.json. Keys
 * built from a template (`measures.${x}`) must at least have their parent object; the parents'
 * members are checked against the code's lists below.
 */
const roots = [
  import.meta.dirname,
  join(import.meta.dirname, '..', '..', 'app', '(staff)', 'staff', 'hiring', 'analytics'),
  join(
    import.meta.dirname,
    '..',
    '..',
    'app',
    '(staff)',
    'staff',
    'hiring',
    'analytics',
    '[measure]',
  ),
];
const files = roots.flatMap((dir) =>
  readdirSync(dir)
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
    .map((f) => join(dir, f)),
);

function lookup(path: string[]): unknown {
  let node: unknown = { analytics: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('analytics messages', () => {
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
        if (!binding || !binding.ns.startsWith('analytics')) continue;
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

  it('has words for every measure, stage, outcome and kind of cost', () => {
    expect(Object.keys(en.measures)).toEqual([...MEASURES]);
    expect(Object.keys(en.how)).toEqual(['scope', ...MEASURES]);
    for (const kind of stageKinds) expect(en.stages).toHaveProperty(kind);
    for (const outcome of OFFER_OUTCOMES) expect(en.outcomes).toHaveProperty(outcome);
    expect(Object.keys(en.cost.kinds)).toEqual([...COST_KINDS]);
  });
});
