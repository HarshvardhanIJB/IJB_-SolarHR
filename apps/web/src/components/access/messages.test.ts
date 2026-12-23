import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/access.json';

/*
 * Every translation key the access screens use must exist in messages/en/access.json. Each
 * `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest binding
 * of that variable above it. Keys built from a template must at least have their parent object.
 * Every error code core's access services can throw has words.
 */
const dir = import.meta.dirname;
const files = readdirSync(dir)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(dir, f));

function lookup(path: string[]): unknown {
  let node: unknown = { access: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('access messages', () => {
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
        if (!binding || !binding.ns.startsWith('access')) continue;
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

  it('has words for every kind, status, state, skip reason and account action', () => {
    const kinds = [
      'login_created',
      'invitation_created',
      'role_grant',
      'role_remove',
      'first_appointment',
      'disable',
      'enable',
      'end_sessions',
      'reset_two_factor',
      'change_phone',
      'change_email',
      'recover',
    ];
    for (const key of kinds) expect(lookup(['access', 'kind', key]), key).toBeTypeOf('string');
    for (const key of ['pending', 'approved', 'applied', 'rejected', 'withdrawn'])
      expect(lookup(['access', 'status', key]), key).toBeTypeOf('string');
    for (const key of ['none', 'notInvited', 'invited', 'active', 'disabled'])
      expect(lookup(['access', 'state', key]), key).toBeTypeOf('string');
    for (const key of ['notFound', 'hasLogin', 'noWorkEmail', 'notCurrent', 'emailTaken'])
      expect(lookup(['access', 'skip', key]), key).toBeTypeOf('string');
    for (const key of ['invalid', 'expired', 'used', 'cancelled'])
      expect(lookup(['access', 'invitation', 'state', key, 'body']), key).toBeTypeOf('string');
    for (const action of kinds.slice(5)) {
      expect(lookup(['access', 'actions', action]), action).toBeTypeOf('string');
      expect(lookup(['access', 'actions', `${action}Title`]), action).toBeTypeOf('string');
      expect(lookup(['access', 'actions', `${action}Body`]), action).toBeTypeOf('string');
    }
  });

  it('has words for every error code the access services can throw', () => {
    const root = join(dir, '../../../../../packages/core/src/auth/admin');
    const thrown = new Set<string>();
    for (const name of readdirSync(root).filter((f) => /\.ts$/.test(f) && !f.includes('test'))) {
      const text = readFileSync(join(root, name), 'utf8');
      for (const m of text.matchAll(/'errors\.access\.(\w+)'/g)) thrown.add(m[1]!);
    }
    // Built from the invitation's state: invitationUsed, invitationExpired, invitationCancelled.
    for (const state of ['Used', 'Expired', 'Cancelled']) thrown.add(`invitation${state}`);
    thrown.add('tooManyTries');
    expect(thrown.size).toBeGreaterThan(20);
    expect([...thrown].filter((code) => lookup(['access', 'errors', code]) === undefined)).toEqual(
      [],
    );
  });
});
