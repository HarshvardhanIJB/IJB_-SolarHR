import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/settlements.json';
import { REASONS } from './hooks';

/*
 * Every translation key the settlement, bonus and gratuity screens use must exist in
 * messages/en/settlements.json. Each `useTranslations('ns')` binds a variable; a call `t('key')` is
 * checked against the latest binding of that variable above it. Keys built from a template must at
 * least have their parent object. Statuses, reasons, deadline states, stale reasons, trail actions and
 * every error code the module throws must have text too.
 */
const files = readdirSync(import.meta.dirname)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(import.meta.dirname, f));
const moduleSrc = join(import.meta.dirname, '../../../../../packages/modules/settlements/src');
const engineSrc = join(import.meta.dirname, '../../../../../packages/payroll/src/settlement');

function lookup(path: string[]): unknown {
  let node: unknown = { settlements: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const quoted = (source: string, from: string, to?: string) => {
  const start = source.indexOf(from);
  const block = source.slice(start, to ? source.indexOf(to, start) : undefined);
  return [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
};

describe('settlements messages', () => {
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
        if (!binding || !binding.ns.startsWith('settlements')) continue;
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

  it('has words for every status, reason, deadline state and stage', () => {
    const constants = readFileSync(join(moduleSrc, 'constants.ts'), 'utf8');
    for (const s of quoted(constants, 'SETTLEMENT_STATUSES', '] as const'))
      expect((en.status as Record<string, string>)[s], s).toBeTruthy();
    for (const s of quoted(constants, 'BONUS_RUN_STATUSES', '] as const'))
      expect((en.bonusStatus as Record<string, string>)[s], s).toBeTruthy();
    for (const s of quoted(constants, 'RECOVERY_TYPES', '] as const'))
      expect((en.recoveryType as Record<string, string>)[s], s).toBeTruthy();
    const engine = readFileSync(join(engineSrc, 'settlement.ts'), 'utf8');
    const reasons = quoted(engine, 'SEPARATION_REASONS = [', '] as const');
    expect(reasons).toEqual([...REASONS]);
    for (const r of reasons) expect((en.reason as Record<string, string>)[r], r).toBeTruthy();
    const states = readFileSync(join(moduleSrc, 'pure/states.ts'), 'utf8');
    for (const d of quoted(states, 'export type DeadlineState', ';'))
      expect((en.deadline as Record<string, string>)[d], d).toBeTruthy();
    for (const r of quoted(states, 'export type StaleReason', ';'))
      expect((en.stale as Record<string, string>)[r], r).toBeTruthy();
    for (const a of ['prepare', 'verify', 'approve', 'pay'])
      expect((en.next as Record<string, string>)[a], a).toBeTruthy();
  });

  it('has words for every trail action and every problem the module records', () => {
    const actions = new Set<string>();
    for (const f of ['settlements.ts', 'approvals.ts', 'payroll.ts']) {
      const source = readFileSync(join(moduleSrc, f), 'utf8');
      for (const m of source.matchAll(/event\(\s*\w+,\s*\w+,\s*'([a-z_]+)'/g)) actions.add(m[1]!);
      for (const m of source.matchAll(
        /'(sent_for_verification|verified|approved|sent_back|paid)'/g,
      ))
        actions.add(m[1]!);
    }
    expect(actions.size).toBeGreaterThan(5);
    for (const a of actions) expect((en.trail as Record<string, string>)[a], a).toBeTruthy();
    const facts = readFileSync(join(moduleSrc, 'facts.ts'), 'utf8');
    const settlements = readFileSync(join(moduleSrc, 'settlements.ts'), 'utf8');
    // Each code is either a problem (stops the calculation) or a warning (shown beside the figures).
    const warning = en.warning as Record<string, string>;
    for (const m of `${facts}\n${settlements}`.matchAll(/'([A-Z][A-Z_]{4,})'/g))
      expect((en.problem as Record<string, string>)[m[1]!] ?? warning[m[1]!], m[1]).toBeTruthy();
    expect(warning.MINIMUM_WAGE_UNKNOWN).toBeTruthy();
  });

  it('has text for every error code the module throws', () => {
    const codes = new Set<string>();
    const walk = (dir: string) => {
      for (const f of readdirSync(dir, { withFileTypes: true })) {
        if (f.isDirectory()) walk(join(dir, f.name));
        else if (f.name.endsWith('.ts') && !f.name.endsWith('.test.ts')) {
          const source = readFileSync(join(dir, f.name), 'utf8');
          for (const m of source.matchAll(/'errors\.settlements\.([A-Za-z]+)'/g)) codes.add(m[1]!);
        }
      }
    };
    walk(moduleSrc);
    expect(codes.size).toBeGreaterThan(30);
    const missing = [...codes].filter(
      (code) => typeof (en.errors as Record<string, string>)[code] !== 'string',
    );
    expect(missing).toEqual([]);
  });

  it('words every settlement item and explanation the calculator writes', () => {
    const engine = readFileSync(join(engineSrc, 'settlement.ts'), 'utf8');
    for (const m of engine.matchAll(/'settlement\.item\.([A-Za-z]+)'/g))
      expect((en.item as Record<string, string>)[m[1]!], m[1]).toBeTruthy();
    for (const file of readdirSync(engineSrc).filter((f) => f.endsWith('.ts'))) {
      const source = readFileSync(join(engineSrc, file), 'utf8');
      for (const m of source.matchAll(/'settlement\.explain\.([A-Za-z]+)'/g))
        expect((en.explain as Record<string, string>)[m[1]!], m[1]).toBeTruthy();
    }
  });

  // One reason covers the final month and the months before it (pay brought in or paid since).
  it('does not put a change of pay in the final month alone', () => {
    const text = (en.stale as Record<string, string>).pay_changed;
    expect(text).toContain('for the leaving month or an earlier one');
  });

  it('says truthfully why an approved settlement a locked run pays cannot be reopened', () => {
    // A locked run is not sent back and, once paid, the settlement is paid: never "pay, then reopen".
    for (const text of [
      (en.errors as Record<string, string>).runLocked,
      (en.detail as Record<string, string>).reopenBlocked,
    ]) {
      expect(text).toContain('cannot be sent back');
      expect(text).toContain('cannot be reopened');
      expect(text).toContain('later payroll run');
      expect(text).not.toMatch(/then reopen|reopen it (after|once)/i);
    }
  });
});

/*
 * Every page carries the whole message catalogue in its serialized data, and the offer screens'
 * guard refuses an engine key (`payroll.line.tds`, an identifier right after `payroll.`) anywhere in
 * the page text. No message value may contain one; a sentence ending in the word "payroll." may.
 */
describe('the message catalogue and the engine-key guard', () => {
  const catalogue = join(import.meta.dirname, '../../../messages/en');
  const ENGINE_KEY = /\bpayroll\.[a-z_]/;
  const texts = (value: unknown, path: string, out: [string, string][]) => {
    if (typeof value === 'string') out.push([path, value]);
    else if (value && typeof value === 'object')
      for (const [k, v] of Object.entries(value)) texts(v, path ? `${path}.${k}` : k, out);
    return out;
  };

  it('has no message value containing an engine key', () => {
    const found: string[] = [];
    for (const file of readdirSync(catalogue).filter((f) => f.endsWith('.json'))) {
      const all = texts(JSON.parse(readFileSync(join(catalogue, file), 'utf8')), '', []);
      for (const [path, text] of all) if (ENGINE_KEY.test(text)) found.push(`${file}: ${path}`);
    }
    expect(found).toEqual([]);
  });

  it('tells a key from a sentence that ends with the word', () => {
    expect(ENGINE_KEY.test('payroll.line.tds')).toBe(true);
    expect(ENGINE_KEY.test('cannot be paid through payroll.')).toBe(false);
    expect(ENGINE_KEY.test('Paid with the April payroll.","held"')).toBe(false);
  });
});
