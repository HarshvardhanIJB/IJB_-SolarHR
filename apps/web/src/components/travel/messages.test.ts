import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/travel.json';
import { FLAG_CODES, LINE_RESULTS, MODES, TRAVEL_MODES } from '@solarhr/module-travel/client';

/*
 * Every translation key the travel screens use must exist in messages/en/travel.json. Each
 * `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest binding
 * of that variable above it. Keys built from a template must at least have their parent object.
 * Every error code the module's services throw, every trail action, every flag, every line result,
 * every mode and class must have words too.
 */
const files = readdirSync(import.meta.dirname)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(import.meta.dirname, f));

function lookup(path: string[]): unknown {
  let node: unknown = { travel: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const moduleSrc = join(import.meta.dirname, '../../../../../packages/modules/travel/src');
const serviceFiles = () =>
  readdirSync(moduleSrc).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

describe('travel messages', () => {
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
        if (!binding || !binding.ns.startsWith('travel')) continue;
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
    for (const file of serviceFiles()) {
      const source = readFileSync(join(moduleSrc, file), 'utf8');
      for (const m of source.matchAll(/'errors\.travel\.([A-Za-z.]+)'/g))
        codes.add(m[1]!.replace(/\./g, '_'));
    }
    expect(codes.size).toBeGreaterThan(30);
    const errors = en.errors as Record<string, unknown>;
    expect([...codes].filter((code) => typeof errors[code] !== 'string')).toEqual([]);
    for (const code of ['payment_nothing', 'payment_tooMuch', 'payment_wrongWay'])
      expect(typeof errors[code], code).toBe('string');
  });

  it('has words for every trail action the services write', () => {
    const actions = new Set<string>([
      'actuals_submitted',
      'actuals_none',
      'recovered_by_payroll',
      'recovery_carried',
      'refund_due',
    ]);
    for (const file of serviceFiles()) {
      const source = readFileSync(join(moduleSrc, file), 'utf8');
      for (const call of source.matchAll(/recordEvent\([\s\S]*?\);/g)) {
        for (const m of call[0].matchAll(/action: '([a-z_]+)'/g)) actions.add(m[1]!);
        // `action: status` in the approval handlers: the statuses the engine can end a request in.
        if (/action: status/.test(call[0]))
          ['rejected', 'sent_back', 'cancelled'].forEach((a) => actions.add(a));
        if (/balance_paid/.test(call[0]))
          ['balance_paid', 'repayment_received'].forEach((a) => actions.add(a));
      }
    }
    const trail = en.record.trail as Record<string, string>;
    expect(actions.size).toBeGreaterThan(10);
    expect([...actions].filter((a) => typeof trail[a] !== 'string')).toEqual([]);
  });

  it('has words for every flag, line result, mode, class, status and payment kind', () => {
    const flags = en.flags as Record<string, string>;
    for (const code of FLAG_CODES) expect(flags[code], code).toBeTruthy();
    const results = en.result as Record<string, string>;
    for (const code of LINE_RESULTS) expect(results[code], code).toBeTruthy();
    const modes = en.modes as Record<string, string>;
    const classes = en.classes as Record<string, string>;
    for (const mode of MODES) {
      expect(modes[mode], mode).toBeTruthy();
      for (const cls of TRAVEL_MODES[mode]) expect(classes[cls], cls).toBeTruthy();
    }
    const status = en.status as Record<string, string>;
    for (const s of [
      'draft',
      'submitted',
      'approved',
      'advance_paid',
      'travelled',
      'settled',
      'sent_back',
      'rejected',
      'cancelled',
    ])
      expect(status[s], s).toBeTruthy();
    const kinds = en.payKind as Record<string, string>;
    for (const k of ['advance', 'balance', 'repayment', 'payroll'])
      expect(kinds[k], k).toBeTruthy();
  });
});
