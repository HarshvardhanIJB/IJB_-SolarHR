import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/interviews.json';

/*
 * Every translation key the interview screens use must exist in messages/en/interviews.json, and
 * every error code the module throws must have a message. Same method as the pipeline test: each
 * `useTranslations('ns')` binds a variable and a call `t('key')` is checked against the latest
 * binding above it; keys built from a template must at least have their parent object.
 */
const here = import.meta.dirname;
const files = [
  ...readdirSync(here)
    .filter(
      (f) =>
        /^(interview|schedule-|feedback-|my-interviews|application-(interviews|checks)|candidate-interviews|screening-step)/.test(
          f,
        ) &&
        /\.tsx?$/.test(f) &&
        !f.endsWith('.test.ts'),
    )
    .map((f) => join(here, f)),
];

function lookup(path: string[]): unknown {
  let node: unknown = { interviews: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('interviews messages', () => {
  for (const file of files) {
    it(`${file.split('/src/')[1]} only uses keys that exist`, () => {
      const source = readFileSync(file, 'utf8');
      const bindings = [
        ...source.matchAll(
          /const (\w+) = (?:await )?(?:useTranslations|getTranslations)\(\s*'([^']+)'\s*\)/g,
        ),
      ].map((m) => ({ at: m.index ?? 0, name: m[1]!, ns: m[2]! }));
      const missing: string[] = [];
      for (const call of source.matchAll(/(?<![\w.])(\w+)\(\s*(['`])([^'`]+)\2/g)) {
        const at = call.index ?? 0;
        const binding = bindings.filter((b) => b.name === call[1] && b.at < at).pop();
        if (!binding || !binding.ns.startsWith('interviews')) continue;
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

  it('has an error message for every error code the module throws', () => {
    const root = join(
      here,
      '..',
      '..',
      '..',
      '..',
      '..',
      'packages',
      'modules',
      'recruitment',
      'src',
    );
    const codes = new Set<string>();
    for (const dir of ['interviews', 'scorecards', 'screening', 'checks']) {
      for (const f of readdirSync(join(root, dir)).filter(
        (x) => x.endsWith('.ts') && !x.includes('test'),
      )) {
        const text = readFileSync(join(root, dir, f), 'utf8');
        for (const m of text.matchAll(/'errors\.interviews\.([A-Za-z_.]+)'/g)) codes.add(m[1]!);
        // Computed codes: the part before `${` is a prefix whose members are listed one by one.
        for (const m of text.matchAll(/`errors\.interviews\.([A-Za-z_.]+)\$\{/g)) {
          const parts = m[1]!.split('.');
          const last = parts.pop()!;
          const parent = lookup(['interviews', 'errors', ...parts]) as
            Record<string, unknown> | undefined;
          expect(
            Object.keys(parent ?? {}).some((k) => (last === '' ? true : k.startsWith(last))),
            m[1]!,
          ).toBe(true);
        }
      }
    }
    const missing = [...codes].filter(
      (code) =>
        !code.endsWith('.') && lookup(['interviews', 'errors', ...code.split('.')]) === undefined,
    );
    expect(missing).toEqual([]);
  });
});
