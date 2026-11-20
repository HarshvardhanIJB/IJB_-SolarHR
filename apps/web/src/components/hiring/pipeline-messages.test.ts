import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/pipeline.json';

/*
 * Every translation key the pipeline screens use must exist in messages/en/pipeline.json. Each
 * `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest binding
 * of that variable above it. Keys built from a template (`status.${x}`) must have their parent object.
 */
const files = [
  ...readdirSync(import.meta.dirname)
    .filter(
      (f) =>
        /^(pipeline-|candidate|candidates-|extraction-|profile-|talent-)/.test(f) &&
        /\.tsx?$/.test(f) &&
        !f.endsWith('.test.ts'),
    )
    .map((f) => join(import.meta.dirname, f)),
  join(import.meta.dirname, '..', 'careers', 'my-applications.tsx'),
];

function lookup(path: string[]): unknown {
  let node: unknown = { pipeline: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('pipeline messages', () => {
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
        if (!binding || !binding.ns.startsWith('pipeline')) continue;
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

  it('has an error message for every error code the module throws', () => {
    const modules = ['pipeline', 'candidates', 'messages', 'extraction', 'pool'];
    const root = join(
      import.meta.dirname,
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
    for (const dir of modules) {
      for (const f of readdirSync(join(root, dir)).filter(
        (x) => x.endsWith('.ts') && !x.includes('test'),
      )) {
        const text = readFileSync(join(root, dir, f), 'utf8');
        for (const m of text.matchAll(/'(errors\.(?:pipeline|notifications)\.[A-Za-z_.]+)'/g))
          codes.add(m[1]!);
        for (const m of text.matchAll(/`errors\.pipeline\.([a-zA-Z.]+)\$\{/g))
          codes.add(`errors.pipeline.${m[1]}`);
      }
    }
    const missing = [...codes].filter((code) => {
      if (code.endsWith('.')) return false; // a prefix of a computed code: its members are listed too
      const path = code
        .replace(/^errors\./, '')
        .replace(/^pipeline\./, '')
        .split('.');
      const own = lookup(['pipeline', 'errors', ...path]);
      const other = lookup(['pipeline', 'errors', ...code.replace(/^errors\./, '').split('.')]);
      return own === undefined && other === undefined;
    });
    expect(missing).toEqual([]);
  });
});
