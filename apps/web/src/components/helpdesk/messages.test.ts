import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import helpdesk from '../../../messages/en/helpdesk.json';

/*
 * Every translation key the help desk and confidential screens use must exist in the messages.
 * Each `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest
 * binding of that variable above it. Every error code the module's services throw must have words
 * too, and every stage the module names.
 */
const messages: Record<string, unknown> = { helpdesk };

function lookup(path: string[]): unknown {
  let node: unknown = messages;
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const files = readdirSync(import.meta.dirname)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(import.meta.dirname, f));
const moduleSrc = join(import.meta.dirname, '../../../../../packages/modules/helpdesk/src');

describe('helpdesk messages', () => {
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
        if (!binding || !binding.ns.startsWith('helpdesk')) continue;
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

  it('has text for every error code the services throw', () => {
    const codes = new Set<string>();
    for (const file of readdirSync(moduleSrc).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    )) {
      const source = readFileSync(join(moduleSrc, file), 'utf8');
      for (const m of source.matchAll(
        /'errors\.((?:confidential|committee|helpdesk)\.[A-Za-z.]+)'/g,
      ))
        codes.add(m[1]!.replace(/\./g, '_'));
    }
    expect(codes.size).toBeGreaterThan(30);
    const errors = helpdesk.errors as Record<string, unknown>;
    expect([...codes].filter((code) => typeof errors[code] !== 'string')).toEqual([]);
  });

  it('has words for every stage, status, priority and kind the module names', () => {
    const stages = helpdesk.confidential.stages as Record<string, string>;
    for (const stage of [
      'received',
      'acknowledged',
      'conciliation',
      'inquiry',
      'report',
      'action',
      'appeal',
      'closed',
      'filed',
      'under_review',
      'hearing',
      'decided',
      'withdrawn',
    ])
      expect(typeof stages[stage], stage).toBe('string');
    for (const status of ['open', 'waiting_employee', 'resolved', 'closed'])
      expect(typeof (helpdesk.status as Record<string, string>)[status], status).toBe('string');
    for (const priority of ['low', 'normal', 'high', 'urgent'])
      expect(typeof (helpdesk.priority as Record<string, string>)[priority], priority).toBe(
        'string',
      );
  });
});
