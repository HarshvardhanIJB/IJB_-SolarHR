import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/loans.json';

/*
 * Every translation key the loans screens use must exist in messages/en/loans.json. Each
 * `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest binding
 * of that variable above it. Keys built from a template (`kind.${x}`) must at least have their parent
 * object. Server error codes are looked up with `has` first, so they are checked separately below.
 */
const dir = import.meta.dirname;
const files = readdirSync(dir)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(dir, f));

function lookup(path: string[]): unknown {
  let node: unknown = { loans: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('loans messages', () => {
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
        if (!binding || !binding.ns.startsWith('loans')) continue;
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

  it('has words for every status, instalment state, kind and error code the server can send', () => {
    for (const key of [
      'requested',
      'approved',
      'disbursed',
      'repaying',
      'closed',
      'rejected',
      'withdrawn',
    ])
      expect(lookup(['loans', 'status', key]), `status ${key}`).toBeTypeOf('string');
    for (const key of ['scheduled', 'recovered', 'short', 'cancelled'])
      expect(lookup(['loans', 'instalment', key]), `instalment ${key}`).toBeTypeOf('string');
    for (const key of ['repaid', 'early', 'written_off'])
      expect(lookup(['loans', 'record', 'closeReason', key]), `close ${key}`).toBeTypeOf('string');
    for (const key of ['instalment', 'carried', 'early_closure', 'write_off'])
      expect(lookup(['loans', 'record', 'recoveryKind', key]), `recovery ${key}`).toBeTypeOf(
        'string',
      );
    for (const code of [
      'invalidTerms',
      'startMonth',
      'noEmployment',
      'noPerson',
      'notApproved',
      'payerSeparate',
      'referenceRequired',
      'paidOn',
      'invalidChange',
      'notRunning',
      'changePending',
      'nothingToPause',
      'carriedPending',
      'nothingOwed',
      'notPending',
      'runMismatch',
      'badDate',
    ])
      expect(lookup(['loans', 'errors', code]), `error ${code}`).toBeTypeOf('string');
  });

  it('uses every error code the loans services can throw', () => {
    const root = join(dir, '../../../../../packages/modules/loans/src');
    const thrown = new Set<string>();
    for (const name of readdirSync(root).filter((f) => /\.ts$/.test(f) && !f.includes('test'))) {
      for (const m of readFileSync(join(root, name), 'utf8').matchAll(/'errors\.loans\.(\w+)'/g))
        thrown.add(m[1]!);
    }
    expect([...thrown].filter((code) => lookup(['loans', 'errors', code]) === undefined)).toEqual(
      [],
    );
  });
});
