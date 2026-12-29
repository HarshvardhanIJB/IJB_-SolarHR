import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/payrollRun.json';
import {
  ISSUE_WORDS,
  LINE_WORDS,
} from '../../../../../packages/modules/payroll-run/src/pure/names';
import { RUN_STATUSES } from '../../../../../packages/modules/payroll-run/src/pure/states';

/*
 * Every translation key the payroll run screens use must exist in messages/en/payrollRun.json. Each
 * `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest binding of
 * that variable above it. Keys built from a template must at least have their parent object. The
 * statuses, check keys, stale reasons and every error code the services throw must have text too.
 */
const files = readdirSync(import.meta.dirname)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(import.meta.dirname, f));

function lookup(path: string[]): unknown {
  let node: unknown = { payrollRun: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const moduleSrc = join(import.meta.dirname, '../../../../../packages/modules/payroll-run/src');

describe('payroll run messages', () => {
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
        if (!binding || !binding.ns.startsWith('payrollRun')) continue;
        const key = call[3]!;
        if (key.includes('${')) {
          // A key built from a template: its static start must name a branch, or the start of keys in one.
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

  it('has text for every run status and stage', () => {
    for (const status of RUN_STATUSES)
      expect((en.status as Record<string, string>)[status], status).toBeTruthy();
    for (const stage of ['draft', 'verify', 'approve', 'lock', 'pay'])
      expect((en.stage as Record<string, string>)[stage], stage).toBeTruthy();
  });

  it('has a title and a text for every pre-run check the service can list', () => {
    const source = readFileSync(join(moduleSrc, 'checks.ts'), 'utf8');
    const block = source.slice(
      source.indexOf('export type CheckKey'),
      source.indexOf('export type CheckLink'),
    );
    const keys = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
    expect(keys.length).toBeGreaterThan(8);
    for (const key of keys) {
      const entry = (en.checks.item as Record<string, { title: string; text: string }>)[key];
      expect(entry?.title, key).toBeTruthy();
      expect(entry?.text, key).toBeTruthy();
    }
  });

  it('has words for every stale reason, variance reason and event the run can show', () => {
    const states = readFileSync(join(moduleSrc, 'pure/states.ts'), 'utf8');
    const stale = [
      ...states.slice(states.indexOf('export type StaleReason')).matchAll(/'([a-z_]+)'/g),
    ].map((m) => m[1]!);
    expect(stale.length).toBe(10);
    for (const key of stale)
      expect((en.run.stale.reason as Record<string, string>)[key], key).toBeTruthy();
    const variance = readFileSync(join(moduleSrc, 'pure/variance.ts'), 'utf8');
    const reasons = [
      ...variance
        .slice(
          variance.indexOf('export type VarianceReason'),
          variance.indexOf('export interface Totals4'),
        )
        .matchAll(/'([a-z_]+)'/g),
    ].map((m) => m[1]!);
    expect(reasons.length).toBeGreaterThan(10);
    for (const key of reasons)
      expect((en.variance.reason as Record<string, string>)[key], key).toBeTruthy();
    const events = [
      ...readFileSync(join(moduleSrc, 'stages.ts'), 'utf8').matchAll(
        /'(sent_for_verification|verified|approved|sent_back|locked|paid)'/g,
      ),
    ].map((m) => m[1]!);
    const written = ['created', 'compute_queued', 'compute_requeued', 'computed', 'cancelled'];
    for (const key of new Set([...events, ...written]))
      expect((en.run.history as Record<string, string>)[key], key).toBeTruthy();
  });

  it('has text for every error code the services throw', () => {
    const codes = new Set<string>();
    for (const file of readdirSync(moduleSrc).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    )) {
      const source = readFileSync(join(moduleSrc, file), 'utf8');
      for (const m of source.matchAll(/'errors\.payrollRun\.([A-Za-z.]+)'/g)) codes.add(m[1]!);
    }
    for (const m of readFileSync(join(moduleSrc, 'pure/states.ts'), 'utf8').matchAll(
      /'errors\.payrollRun\.([A-Za-z.]+)'/g,
    ))
      codes.add(m[1]!);
    expect(codes.size).toBeGreaterThan(40);
    const flat = (key: string) =>
      key
        .split('.')
        .reduce<unknown>(
          (n, part) =>
            n && typeof n === 'object' ? (n as Record<string, unknown>)[part] : undefined,
          en.errors,
        );
    const missing = [...codes].filter((code) => typeof flat(code) !== 'string');
    expect(missing).toEqual([]);
  });

  it('keeps the line and issue words in the module the screens and the letters share', () => {
    expect(LINE_WORDS['pf_employee']).toBe('PF (employee)');
    expect(ISSUE_WORDS['RULE_UNVERIFIED']).toBeTruthy();
  });
});
