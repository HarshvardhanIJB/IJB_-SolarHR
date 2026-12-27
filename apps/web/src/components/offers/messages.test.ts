import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/offers.json';

/*
 * Every translation key the offers screens use must exist in messages/en/offers.json. Each
 * `useTranslations('ns')` binds a variable (also through `loose(...)`); a call `t('key')` is checked
 * against the latest binding of that variable above it. Keys built from a template
 * (`state.${x}`) must at least have their parent object.
 */
const roots = [
  import.meta.dirname,
  join(import.meta.dirname, '..', '..', 'app', '(staff)', 'staff', 'hiring', 'offers'),
  join(import.meta.dirname, '..', '..', 'app', '(candidate)', 'candidate', 'offers', '[id]'),
];
const files = roots.flatMap((dir) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && /\.tsx?$/.test(f.name) && !f.name.endsWith('.test.ts'))
    .map((f) => join(dir, f.name)),
);

function lookup(path: string[]): unknown {
  let node: unknown = { offers: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('offers messages', () => {
  for (const file of files) {
    it(`${file.split('/src/')[1]} only uses keys that exist`, () => {
      const source = readFileSync(file, 'utf8');
      const bindings = [
        ...source.matchAll(
          /const (\w+) = (?:loose\()?(?:await )?(?:useTranslations|getTranslations)\('([^']+)'\)/g,
        ),
      ].map((m) => ({ at: m.index ?? 0, name: m[1]!, ns: m[2]! }));
      const missing: string[] = [];
      for (const call of source.matchAll(/(?<![\w.])(\w+)\(\s*(['`])([^'`]+)\2/g)) {
        const at = call.index ?? 0;
        const binding = bindings.filter((b) => b.name === call[1] && b.at < at).pop();
        if (!binding || !binding.ns.startsWith('offers')) continue;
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

  it('names every engine line the letters name, with the same words', async () => {
    const { LINE_NAMES, NEUTRAL_LINE_NAME } = await import('@solarhr/module-offers/client');
    expect(
      Object.keys(en.breakdown.lines)
        .filter((k) => k !== 'other')
        .sort(),
    ).toEqual(Object.keys(LINE_NAMES).sort());
    for (const [key, name] of Object.entries(LINE_NAMES)) {
      expect((en.breakdown.lines as Record<string, string>)[key], key).toBe(name);
    }
    expect(en.breakdown.lines.other).toBe(NEUTRAL_LINE_NAME);
  });

  it('has English text for every state and event the module knows', async () => {
    const { OFFER_STATES } = await import('@solarhr/module-offers/client');
    for (const state of OFFER_STATES) {
      expect(en.state[state as keyof typeof en.state], state).toBeTruthy();
    }
  });

  // The approval bar reads `hiring.errors`, and only the offer's own screen may approve one.
  it('has words for a refused approval, and no generic or bulk button for offers', async () => {
    const hiring = (await import('../../../messages/en/hiring.json')).default;
    expect(hiring.errors.offers.figuresUnread).toContain('Tick');
    const { BULK_SAFE_TYPES, INLINE_DECISION_TYPES } = await import('@solarhr/module-home/pure');
    for (const type of [...BULK_SAFE_TYPES, ...INLINE_DECISION_TYPES])
      expect(type.startsWith('offers.'), type).toBe(false);
  });
});
