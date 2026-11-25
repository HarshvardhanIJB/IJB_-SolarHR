import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/expenses.json';
import { FLAG_CODES } from '@solarhr/module-expenses/client';

/*
 * Every translation key the expenses screens use must exist in messages/en/expenses.json. Each
 * `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest binding
 * of that variable above it. Keys built from a template must at least have their parent object.
 * Every error code the module's services throw, every trail action, every flag and every approval
 * step state must have words too.
 */
const files = readdirSync(import.meta.dirname)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(import.meta.dirname, f));

function lookup(path: string[]): unknown {
  let node: unknown = { expenses: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const moduleSrc = join(import.meta.dirname, '../../../../../packages/modules/expenses/src');

describe('expenses messages', () => {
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
        if (!binding || !binding.ns.startsWith('expenses')) continue;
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
      for (const m of source.matchAll(/'errors\.expenses\.([A-Za-z.]+)'/g))
        codes.add(m[1]!.replace(/\./g, '_'));
    }
    codes.add('own_verify');
    codes.add('own_approve');
    codes.add('own_pay');
    expect(codes.size).toBeGreaterThan(40);
    const missing = [...codes].filter(
      (code) => typeof (en.errors as Record<string, unknown>)[code] !== 'string',
    );
    expect(missing).toEqual([]);
  });

  it('has words for every trail action the services write', () => {
    const actions = new Set<string>();
    for (const file of readdirSync(moduleSrc).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    )) {
      const source = readFileSync(join(moduleSrc, file), 'utf8');
      for (const call of source.matchAll(/recordEvent\([\s\S]*?\);/g)) {
        for (const m of call[0].matchAll(/action: '([a-z_]+)'/g)) actions.add(m[1]!);
        if (call[0].includes('action: `line_${status}`')) {
          actions.add('line_accepted');
          actions.add('line_reduced');
          actions.add('line_rejected');
        }
        // `action: status` in the approval handlers: the statuses the engine can end a request in.
        if (/action: status/.test(call[0]))
          ['approved', 'rejected', 'sent_back', 'withdrawn'].forEach((a) => actions.add(a));
      }
    }
    const trail = en.record.trail as Record<string, string>;
    expect(actions.size).toBeGreaterThan(10);
    expect([...actions].filter((a) => typeof trail[a] !== 'string')).toEqual([]);
  });

  it('has words for every policy flag, with the action it can carry', () => {
    const flags = en.flags as unknown as Record<string, Record<string, string>>;
    for (const code of FLAG_CODES) expect(flags[code], code).toBeTruthy();
    for (const code of [
      'over_bill_limit',
      'over_day_limit',
      'over_month_limit',
      'outside_window',
    ]) {
      expect(flags[code]!.block, code).toBeTruthy();
      expect(flags[code]!.exception, code).toBeTruthy();
    }
    expect(flags.file_missing!.block).toBeTruthy();
    expect(flags.file_missing!.info).toBeTruthy();
  });
});
