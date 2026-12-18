import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import performance from '../../../messages/en/performance.json';
import performanceCycles from '../../../messages/en/performanceCycles.json';
import performanceFeedback from '../../../messages/en/performanceFeedback.json';
import performanceGoals from '../../../messages/en/performanceGoals.json';
import performanceReviews from '../../../messages/en/performanceReviews.json';

/*
 * Every translation key the performance screens use must exist in the messages (the namespaces
 * `performance`, `performanceGoals`, `performanceReviews`, `performanceCycles` and
 * `performanceFeedback`). Each `useTranslations('ns')` binds a variable; a call `t('key')` is checked
 * against the latest binding of that variable above it. Keys built from a template must at least have
 * their parent object. Every error code the module's services throw must have words too.
 */
const messages: Record<string, unknown> = {
  performance,
  performanceCycles,
  performanceFeedback,
  performanceGoals,
  performanceReviews,
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

function lookup(path: string[]): unknown {
  let node: unknown = messages;
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const files = sourceFiles(import.meta.dirname);
const moduleSrc = join(import.meta.dirname, '../../../../../packages/modules/performance/src');

describe('performance messages', () => {
  it('finds the screens', () => {
    expect(files.length).toBeGreaterThan(3);
  });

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
        if (!binding || !binding.ns.startsWith('performance')) continue;
        const key = call[3]!;
        if (key.includes('${')) {
          const prefix = key.slice(0, key.indexOf('${'));
          const parts = prefix.split('.');
          const stem = parts.pop() ?? '';
          const parent = lookup([...binding.ns.split('.'), ...parts.filter(Boolean)]);
          const ok =
            parent !== null &&
            typeof parent === 'object' &&
            (stem === '' || Object.keys(parent as object).some((k) => k.startsWith(stem)));
          if (!ok) missing.push(`${binding.ns}: ${key}`);
        } else if (lookup([...binding.ns.split('.'), ...key.split('.')]) === undefined) {
          missing.push(`${binding.ns}: ${key}`);
        }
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
      for (const m of source.matchAll(/'errors\.performance\.([A-Za-z.]+)'/g))
        codes.add(m[1]!.replace(/\./g, '_'));
    }
    // Template problems are thrown as `errors.performance.template.<problem>`.
    for (const problem of [
      'scaleTooShort',
      'scaleTooLong',
      'scaleValueWhole',
      'scaleAscending',
      'scaleLabel',
      'questionKey',
      'questionKeyTwice',
      'questionPrompt',
      'noQuestion_self',
      'noQuestion_manager',
      'noManagerRating',
    ])
      codes.add(`template_${problem}`);
    expect(codes.size).toBeGreaterThan(50);
    const errors = performance.errors as Record<string, unknown>;
    expect([...codes].filter((code) => typeof errors[code] !== 'string')).toEqual([]);
  });

  it('has words for every status, stage, level, unit and kind the module names', () => {
    const common = performance.common as unknown as Record<string, Record<string, string>>;
    const has = (group: string, keys: readonly string[]) =>
      expect(keys.filter((k) => typeof common[group]?.[k] !== 'string')).toEqual([]);
    has('status', ['draft', 'open', 'calibration', 'released', 'closed']);
    has('stage', ['self', 'peer', 'manager', 'calibration', 'release']);
    has('level', ['company', 'department', 'individual']);
    has('unit', ['percent', 'count', 'amount']);
    has('goalStatus', ['active', 'achieved', 'dropped']);
    has('confidence', ['on_track', 'at_risk', 'off_track']);
    has('feedbackKind', ['praise', 'suggestion']);
    has('noteKind', ['shared', 'private']);
  });
});
