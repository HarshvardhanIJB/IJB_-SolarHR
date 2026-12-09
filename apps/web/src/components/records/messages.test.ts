import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import messages from '../../../messages/en';

/*
 * Every key the WP-55 screens ask for exists. Each file opens translators with `useNs('a.b')`; every
 * literal key passed to one is looked up in one of the file's groups for that name, and a key built
 * at run time is checked by its literal prefix.
 */

const root = messages as unknown as Record<string, unknown>;
const lookup = (path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined,
      root,
    );

const folders = ['records', 'assets', 'movements'].map((f) =>
  resolve(import.meta.dirname, '..', f),
);
const sources = folders.flatMap((dir) =>
  readdirSync(dir)
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
    .map((f) => join(dir, f)),
);

describe('asset, move and record-change messages', () => {
  for (const file of sources) {
    const src = readFileSync(file, 'utf8');
    const vars = new Map<string, string[]>();
    for (const m of src.matchAll(/const (\w+) = useNs\('([\w.]+)'\)/g))
      vars.set(m[1]!, [...(vars.get(m[1]!) ?? []), m[2]!]);
    if (vars.size === 0) continue;
    it(`${file.split('/components/')[1]}: every key exists`, () => {
      const missing: string[] = [];
      for (const [name, spaces] of vars) {
        for (const m of src.matchAll(new RegExp(`(?<![\\w.])${name}\\('([\\w.]+)'`, 'g'))) {
          if (!spaces.some((ns) => lookup(`${ns}.${m[1]}`) !== undefined))
            missing.push(`${name}('${m[1]}') in ${spaces.join(' | ')}`);
        }
        for (const m of src.matchAll(new RegExp(`(?<![\\w.])${name}\\(\`([\\w.]*)\\$\\{`, 'g'))) {
          const prefix = m[1]!.replace(/\.$/, '');
          if (prefix && !spaces.some((ns) => typeof lookup(`${ns}.${prefix}`) === 'object'))
            missing.push(`${name}(\`${m[1]}…\`) in ${spaces.join(' | ')}`);
        }
      }
      expect(missing).toEqual([]);
    });
  }

  it('has words for every status, kind and outcome the server can send', () => {
    for (const path of [
      'assets.status.under_repair',
      'assets.outcome.returned_damaged',
      'movements.status.failed',
      'movements.letter.waiting_for_template',
      'records.section.identifier',
      'records.status.sent_back',
    ])
      expect(lookup(path), path).toBeTruthy();
  });
});
