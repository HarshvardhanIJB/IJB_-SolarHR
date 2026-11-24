import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BULK_SAFE_TYPES, INLINE_DECISION_TYPES } from '@solarhr/module-home/pure';
import en from '../../../messages/en/home.json';
import { APPROVAL_KINDS, kindKey, screenFor } from './kinds';

/*
 * The mapping from an approval's entity type to its words and screen must cover every kind of
 * approval a module registers. Registered kinds are found in the source: each `defineApprovalEntity`
 * call names its entity type by a constant, which is resolved in the same package. A module that adds
 * an approval without adding its entry here (and its words in home.json) fails this test.
 */

const root = resolve(import.meta.dirname, '../../../../..');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/** Entity types registered anywhere in the product code (tests and the engine's own fixture left out). */
function registeredTypes(): string[] {
  const packages = [
    join(root, 'packages/core/src'),
    ...readdirSync(join(root, 'packages/modules')).map((m) =>
      join(root, 'packages/modules', m, 'src'),
    ),
  ];
  const found = new Set<string>();
  for (const dir of packages) {
    let files: string[];
    try {
      files = sourceFiles(dir);
    } catch {
      continue;
    }
    const texts = new Map(files.map((f) => [f, readFileSync(f, 'utf8')]));
    const constants = new Map<string, string>();
    for (const text of texts.values()) {
      for (const m of text.matchAll(
        /(?:export )?const ([A-Z][A-Z0-9_]+)\s*(?::\s*string)?\s*=\s*'([a-z_]+\.[a-z_]+)'/g,
      )) {
        constants.set(m[1]!, m[2]!);
      }
    }
    for (const [file, text] of texts) {
      if (/registry\.ts$|test-fixture\.ts$/.test(file)) continue;
      for (const call of text.matchAll(
        /defineApprovalEntity\(\{\s*entityType:\s*([A-Za-z_]+|'[^']+')/g,
      )) {
        const ref = call[1]!;
        const value = ref.startsWith("'") ? ref.slice(1, -1) : constants.get(ref);
        expect(value, `${file}: entity type ${ref} could not be resolved`).toBeTruthy();
        found.add(value!);
      }
    }
  }
  return [...found].sort();
}

describe('approval kinds mapping', () => {
  const registered = registeredTypes();

  it('finds the registered approval kinds in the source', () => {
    expect(registered.length).toBeGreaterThan(25);
    expect(registered).toContain('leave.request');
    expect(registered).toContain('offers.offer_version');
  });

  it('has an entry for every registered approval entity type', () => {
    const missing = registered.filter((type) => !(type in APPROVAL_KINDS));
    expect(missing).toEqual([]);
  });

  it('has no entry for a kind that is not registered any more', () => {
    expect(Object.keys(APPROVAL_KINDS).filter((type) => !registered.includes(type))).toEqual([]);
  });

  it('has words for every entry and its module, and never shows the entity type', () => {
    const kinds = en.inbox.kinds as Record<string, { name: string; needs: string }>;
    const modules = en.inbox.modules as Record<string, string>;
    for (const [type, def] of Object.entries(APPROVAL_KINDS)) {
      expect(kinds[def.key]?.name, type).toBeTruthy();
      expect(kinds[def.key]?.needs, type).toContain('{count');
      expect(modules[def.module], type).toBeTruthy();
      expect(kinds[def.key]!.name).not.toContain('.');
      expect(kinds[def.key]!.name).not.toBe(type);
    }
    expect(kinds['unknown']).toBeTruthy();
    expect(kindKey('some.unregistered_kind')).toBe('unknown');
  });

  it('gives each entry its own key and a same-site screen (or none)', () => {
    const keys = Object.values(APPROVAL_KINDS).map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const type of Object.keys(APPROVAL_KINDS)) {
      const screen = screenFor(type, '00000000-0000-4000-8000-000000000001');
      if (screen !== null) expect(screen, type).toMatch(/^\/staff\//);
    }
  });

  it('decides in the inbox only kinds that are mapped, and allows bulk only for kinds decided there', () => {
    for (const type of INLINE_DECISION_TYPES) expect(type in APPROVAL_KINDS, type).toBe(true);
    for (const type of BULK_SAFE_TYPES) expect(INLINE_DECISION_TYPES, type).toContain(type);
  });

  it('never allows pay-related kinds to be decided in bulk', () => {
    const pay = /^(payroll|compensation|offers|period_close|recruitment|people|rules|joining)\./;
    for (const type of BULK_SAFE_TYPES) expect(type).not.toMatch(pay);
    expect(BULK_SAFE_TYPES).not.toContain('attendance.holiday_work');
  });
});
