import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/home.json';

/*
 * Every translation key the home, team, organisation and inbox screens use must exist in
 * messages/en/home.json. Each `useTranslations('ns')` binds a variable; a call `t('key')` is checked
 * against the latest binding of that variable above it. Keys built from a template must at least have
 * their parent object.
 */
const dirs = [import.meta.dirname, join(import.meta.dirname, '../home')];
const files = dirs.flatMap((dir) =>
  readdirSync(dir)
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
    .map((f) => join(dir, f)),
);

function lookup(path: string[]): unknown {
  let node: unknown = { home: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('home messages', () => {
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
        if (!binding || !binding.ns.startsWith('home')) continue;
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

  it('has text for every presence state, need kind and request status', () => {
    const presence = en.team.presence as Record<string, string>;
    for (const state of [
      'in',
      'wfh',
      'on_duty',
      'half_day',
      'on_leave',
      'not_yet',
      'absent',
      'off',
      'unknown',
    ]) {
      expect(presence[state], state).toBeTruthy();
    }
    const needs = en.needs as Record<string, string>;
    for (const kind of [
      'approvals',
      'sent_back',
      'joining_task',
      'acknowledgement',
      'onboarding',
    ]) {
      expect(needs[kind], kind).toBeTruthy();
    }
    expect(needs['payroll_stage_lock']).toBeTruthy();
    expect(needs['payroll_stage_pay']).toBeTruthy();
    for (const key of [
      'verification_verify',
      'verification_close',
      'probation_review',
      'probation_decision',
    ])
      expect(needs[key], key).toBeTruthy();
    const status = en.inbox.status as Record<string, string>;
    for (const s of ['pending', 'approved', 'rejected', 'sent_back', 'withdrawn'])
      expect(status[s], s).toBeTruthy();
  });

  it('has a name and a group for every navigation entry', async () => {
    const { NAV_ENTRIES, NAV_GROUPS } = await import('@solarhr/module-home/pure');
    const items = en.nav.items as Record<string, string>;
    const groups = en.nav.groups as Record<string, string>;
    for (const entry of NAV_ENTRIES) expect(items[entry.id], entry.id).toBeTruthy();
    for (const group of NAV_GROUPS) expect(groups[group], group).toBeTruthy();
    expect(items['suggestions']).toBeTruthy();
  });

  it('has an error text for every error the engine and this package can raise', () => {
    const errors = en.errors as Record<string, string>;
    const dir = join(import.meta.dirname, '../../../../../packages/core/src/approvals');
    const codes = new Set<string>(['home_notBulkSafe']);
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts') && !x.includes('.test.'))) {
      for (const m of readFileSync(join(dir, f), 'utf8').matchAll(
        /'errors\.approvals\.([A-Za-z]+)'/g,
      )) {
        codes.add(`approvals_${m[1]}`);
      }
    }
    // Configuration errors (a workflow that is not valid, a missing workflow) are for administrators.
    for (const code of [...codes].filter(
      (c) =>
        !/invalidWorkflow|noWorkflow|unknownEntityType|title|alreadyOpen|alreadyAssigned|approverNotStaff/.test(
          c,
        ),
    )) {
      expect(errors[code], code).toBeTruthy();
    }
  });

  it('has words for every fact label, every kind of correction, day, outcome and change, and system step', () => {
    const f = en.inbox.facts as Record<string, unknown>;
    for (const key of [
      'type',
      'dates',
      'length',
      'balance',
      'reason',
      'endsFrom',
      'change',
      'day',
      'correction',
      'recorded',
      'asked',
      'dayType',
      'worked',
      'earns',
      'position',
      'effective',
    ]) {
      expect(typeof f[key], key).toBe('string');
    }
    const group = (name: string) => f[name] as Record<string, string>;
    for (const k of ['missed_punch', 'wrong_time', 'wfh', 'on_duty']) {
      expect(group('correctionKind')[k], k).toBeTruthy();
      expect(group('correctionCounts')[k], k).toBeTruthy();
    }
    for (const k of ['holiday', 'weekly_off']) expect(group('dayKind')[k], k).toBeTruthy();
    for (const k of ['comp_off', 'extra_pay']) expect(group('outcome')[k], k).toBeTruthy();
    for (const k of ['create', 'update', 'move', 'reporting_line', 'freeze', 'unfreeze', 'close'])
      expect(group('changeKind')[k], k).toBeTruthy();
    for (const k of [
      'present',
      'half_day',
      'absent',
      'weekly_off',
      'holiday',
      'on_leave',
      'work_from_home',
      'on_duty',
    ])
      expect(group('status')[k], k).toBeTruthy();
    const system = en.inbox.trail.system as Record<string, string>;
    for (const k of ['step_skipped', 'step_unassigned', 'remind', 'escalate'])
      expect(system[k], k).toBeTruthy();
    // A skipped step reads as a sentence, not as a person who did something.
    expect(system['step_skipped']).toBe('A step was skipped: not needed');
  });

  it('words the waiting time as waiting, not as a length', () => {
    expect(en.inbox.row.waiting).toContain('Waiting #');
    expect(en.inbox.row.waiting).toContain('Since today');
  });
});
