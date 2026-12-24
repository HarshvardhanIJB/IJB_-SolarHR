import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BENEFIT_KINDS,
  CLAIM_STATUSES,
  DEDUCTION_STARTS,
  EMPLOYMENT_TYPES,
  ENROLMENT_STATUSES,
  EXIT_COVER_RULES,
  LEAVER_RULES,
  LIFE_EVENTS,
  MEMBER_CLASSES,
  PART_MONTHS,
  UNPAID_LEAVE_RULES,
  WINDOW_REASONS,
} from '@solarhr/module-benefits/client';
import en from '../../../messages/en/benefits.json';

/*
 * Every translation key the benefits screens use must exist in messages/en/benefits.json. Each
 * `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest binding
 * of that variable above it. Keys built from a template (`kind.${x}`) must at least have their parent
 * object. Server error codes are looked up with `has` first, so they are checked separately below.
 */
const dir = import.meta.dirname;
const files = readdirSync(dir)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(dir, f));

function lookup(path: string[]): unknown {
  let node: unknown = { benefits: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('benefits messages', () => {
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
        if (!binding || !binding.ns.startsWith('benefits')) continue;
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

  it('has words for every status, kind, rule and error code the server can send', () => {
    for (const [group, keys] of [
      ['status.enrolment', ENROLMENT_STATUSES],
      ['status.claim', CLAIM_STATUSES],
      ['memberClass', MEMBER_CLASSES],
      ['kind', BENEFIT_KINDS],
      ['rule.deductionStart', DEDUCTION_STARTS],
      ['rule.partMonth', PART_MONTHS],
      ['rule.unpaidLeave', UNPAID_LEAVE_RULES],
      ['rule.exitCover', EXIT_COVER_RULES],
      ['rule.leaverShortfall', LEAVER_RULES],
      ['lifeEvent.events', LIFE_EVENTS],
      ['enrolment.reason', WINDOW_REASONS],
      ['employmentType', EMPLOYMENT_TYPES],
    ] as const)
      for (const key of keys)
        expect(lookup(['benefits', ...group.split('.'), key]), `${group} ${key}`).toBeTypeOf(
          'string',
        );
  });

  it('uses every error code the benefits services can throw', () => {
    const root = join(dir, '../../../../../packages/modules/benefits/src');
    const thrown = new Set<string>();
    for (const name of readdirSync(root).filter((f) => /\.ts$/.test(f) && !f.includes('test'))) {
      for (const m of readFileSync(join(root, name), 'utf8').matchAll(
        /errors\.benefits\.([a-zA-Z_]+)/g,
      ))
        thrown.add(m[1]!);
    }
    expect(
      [...thrown].filter((code) => lookup(['benefits', 'errors', code]) === undefined),
    ).toEqual([]);
  });
});
