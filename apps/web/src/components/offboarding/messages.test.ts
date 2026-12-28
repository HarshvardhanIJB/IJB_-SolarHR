import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import messages from '../../../messages/en';

/*
 * Every key the offboarding screens ask for exists, and every refusal the offboarding services can
 * throw (`errors.offboarding.<code>`) has words in `offboarding.errors`. Keys built at run time are
 * checked by their literal prefix.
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

const here = resolve(import.meta.dirname);
const sources = readdirSync(here)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(here, f));

describe('offboarding messages', () => {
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
          const prefix = m[1]!.replace(/[._]$/, '');
          if (
            prefix &&
            !spaces.some((ns) => {
              const node = lookup(`${ns}`) as Record<string, unknown> | undefined;
              return node && Object.keys(node).some((k) => k.startsWith(prefix));
            })
          )
            missing.push(`${name}(\`${m[1]}…\`) in ${spaces.join(' | ')}`);
        }
      }
      expect(missing).toEqual([]);
    });
  }

  it('words every refusal code the offboarding services throw', () => {
    const dir = resolve(here, '../../../../../packages/modules/offboarding/src');
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(
      (f) => f.endsWith('.ts') && !f.includes('.test.'),
    );
    const codes = new Set<string>();
    for (const f of files) {
      const text = readFileSync(join(dir, f), 'utf8');
      for (const m of text.matchAll(/errors\.offboarding\.(\w+)/g)) codes.add(m[1]!);
      // Codes built from a block name: `errors.offboarding.${block}` (pure stage and letter blocks).
    }
    const pure =
      readFileSync(join(dir, 'pure/stages.ts'), 'utf8') +
      readFileSync(join(dir, 'pure/letters.ts'), 'utf8') +
      readFileSync(join(dir, 'pure/notice.ts'), 'utf8') +
      readFileSync(join(dir, 'pure/policy.ts'), 'utf8');
    for (const m of pure.matchAll(/'([a-z][A-Za-z]+)'/g))
      if (
        lookup(`offboarding.errors.${m[1]}`) === undefined &&
        /[A-Z]/.test(m[1]!) &&
        !['early_release'].includes(m[1]!)
      )
        codes.add(m[1]!);
    const missing = [...codes].filter((c) => lookup(`offboarding.errors.${c}`) === undefined);
    expect(missing).toEqual([]);
  });

  it('has words for every stage, kind and status the server can send', () => {
    for (const path of [
      'offboarding.stage.dismissed',
      'offboarding.reason.disablement',
      'offboarding.letterStatus.waiting_for_template',
      'offboarding.deadline.paid_late',
      'offboarding.item.not_cleared',
    ])
      expect(lookup(path)).toBeTypeOf('string');
  });
});
