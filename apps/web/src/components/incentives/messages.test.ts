import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/incentives.json';

/*
 * Every translation key the incentives screens use must exist in messages/en/incentives.json. Each
 * `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest binding
 * of that variable above it. Keys built from a template (`event.${x}`) must at least have their
 * parent object. Server error codes are looked up with `has` first, so they are checked separately.
 */
const dir = import.meta.dirname;
const files = readdirSync(dir)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(dir, f));

function lookup(path: string[]): unknown {
  let node: unknown = { incentives: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('incentives messages', () => {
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
        if (!binding || !binding.ns.startsWith('incentives')) continue;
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

  it('has words for every working step, rule step, stage and state the server can send', () => {
    for (const key of [
      'measure_actual',
      'target_none',
      'target_target',
      'target_attainment',
      'target_payout',
      'slab_all',
      'slab_part',
      'deal_mine',
      'milestone_mine',
      'referral_done',
      'referral_notYet',
      'retention_stayed',
      'retention_left',
      'event_notEligible',
      'late',
      'late_for',
      'late_adjust',
      'factor_byDay',
      'factor_cutoff',
      'cap_cycle',
      'cap_year',
      'clawback',
      'result',
      'rule_kind',
      'rule_measure',
      'rule_eligibility',
      'rule_notice',
      'rule_cycle',
      'rule_target',
      'rule_threshold',
      'rule_thresholdLast',
      'rule_slabMode',
      'rule_slabRow',
      'rule_slabLast',
      'rule_deal',
      'rule_milestone',
      'rule_role',
      'rule_referral',
      'rule_retention',
      'rule_caps',
      'rule_part',
      'rule_rounding',
      'rule_component',
    ])
      expect(lookup(['incentives', 'words', key]), `words ${key}`).toBeTypeOf('string');
    for (const key of ['draft', 'computed', 'verified', 'approved', 'paid', 'cancelled'])
      expect(lookup(['incentives', 'cycleStatus', key]), `status ${key}`).toBeTypeOf('string');
    for (const key of ['draft', 'approved', 'retired'])
      expect(lookup(['incentives', 'versionStatus', key]), `version ${key}`).toBeTypeOf('string');
    for (const key of ['open', 'in_cycle', 'paid', 'voided'])
      expect(lookup(['incentives', 'inputStatus', key]), `input ${key}`).toBeTypeOf('string');
    for (const key of ['earning', 'adjustment', 'clawback'])
      expect(lookup(['incentives', 'lineKind', key]), `line ${key}`).toBeTypeOf('string');
    for (const key of ['target', 'slab', 'deal', 'milestone', 'referral', 'retention'])
      expect(lookup(['incentives', 'kind', key]), `kind ${key}`).toBeTypeOf('string');
    for (const key of [
      'opened',
      'computed',
      'sent_for_verification',
      'verified',
      'approved',
      'sent_back',
      'paid',
    ])
      expect(lookup(['incentives', 'cycle', 'event', key]), `event ${key}`).toBeTypeOf('string');
  });

  it('has words for every error code the incentives services can throw', () => {
    const roots = [
      join(dir, '../../../../../packages/modules/incentives/src'),
      join(dir, '../../../../../packages/modules/incentives/src/pure'),
    ];
    const thrown = new Set<string>();
    for (const root of roots) {
      for (const name of readdirSync(root).filter((f) => /\.ts$/.test(f) && !f.includes('test'))) {
        const text = readFileSync(join(root, name), 'utf8');
        for (const m of text.matchAll(/'errors\.incentives\.(?:stage\.)?(\w+)'/g)) {
          const stage = m[0].includes('.stage.');
          thrown.add(stage ? `stage_${m[1]}` : m[1]!);
        }
        for (const m of text.matchAll(/\b(?:fail|bad)\(\s*'(\w+)'/g)) thrown.add(m[1]!);
      }
    }
    expect(
      [...thrown].filter((code) => lookup(['incentives', 'errors', code]) === undefined),
    ).toEqual([]);
  });
});
