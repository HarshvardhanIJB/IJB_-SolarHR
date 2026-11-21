import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import messages from '../../../messages/en/onboarding.json';

/*
 * Every key a screen asks for exists in the onboarding messages. The compiler cannot check this (the typed
 * key union of all screens together is too large), so this test reads each source file, collects the
 * namespaces it opens with `useT('…')` and every literal key it passes to a translator, and looks each one up
 * in at least one of those namespaces. Keys built at run time (a template literal) are checked by their prefix.
 */

const here = import.meta.dirname;
const root = messages as Record<string, unknown>;

function lookup(path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined,
      root,
    );
}

const sources = readdirSync(here).filter((f) => /\.(tsx|ts)$/.test(f) && !f.endsWith('.test.ts'));

describe('onboarding messages', () => {
  for (const file of sources) {
    const src = readFileSync(join(here, file), 'utf8');
    const vars = new Map<string, string[]>();
    const namespaces = new Set<string>();
    for (const m of src.matchAll(/const (\w+) = useT\('([\w.]+)'\)/g)) {
      vars.set(m[1]!, [...(vars.get(m[1]!) ?? []), m[2]!]);
      namespaces.add(m[2]!);
    }
    if (namespaces.size === 0) continue;
    it(`${file}: every key exists in one of its namespaces`, () => {
      const missing: string[] = [];
      for (const [name, spaces] of vars) {
        for (const m of src.matchAll(new RegExp(`\\b${name}(?:\\.has)?\\('([\\w.]+)'`, 'g'))) {
          const key = m[1]!;
          if (!spaces.some((ns) => lookup(`${ns}.${key}`) !== undefined))
            missing.push(`${name}('${key}') in ${spaces.join(' | ')}`);
        }
        for (const m of src.matchAll(new RegExp(`\\b${name}\\(\`([\\w.]*)\\$\\{`, 'g'))) {
          const prefix = m[1]!.replace(/\.$/, '');
          if (prefix === '') continue;
          if (!spaces.some((ns) => typeof lookup(`${ns}.${prefix}`) === 'object'))
            missing.push(`${name}(\`${m[1]}…\`) in ${spaces.join(' | ')}`);
        }
      }
      expect(missing).toEqual([]);
    });
  }

  it('has no empty text', () => {
    const empty: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (typeof node === 'string') {
        if (node.trim() === '' && !path.endsWith('notWaiting.submitted')) empty.push(path);
      } else if (node && typeof node === 'object')
        for (const [k, v] of Object.entries(node)) walk(v, `${path}.${k}`);
    };
    walk(root, 'onboarding');
    expect(empty).toEqual([]);
  });

  it('keeps raw engine and translation keys out of the texts', () => {
    const bad: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (typeof node === 'string') {
        if (/\b(onboarding|people|payroll)\.[a-z_]+\.[a-z_]+/.test(node)) bad.push(path);
      } else if (node && typeof node === 'object')
        for (const [k, v] of Object.entries(node)) walk(v, `${path}.${k}`);
    };
    walk(root, 'onboarding');
    expect(bad).toEqual([]);
  });
});
