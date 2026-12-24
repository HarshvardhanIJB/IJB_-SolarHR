import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/timesheets.json';

/*
 * Every translation key the timesheet screens use must exist in messages/en/timesheets.json. Each
 * `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest binding
 * of that variable above it. Every error code the module's services throw must have words too.
 */
const files = readdirSync(import.meta.dirname)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(import.meta.dirname, f));

function lookup(path: string[]): unknown {
  let node: unknown = { timesheets: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const moduleSrc = join(import.meta.dirname, '../../../../../packages/modules/timesheets/src');

describe('timesheet messages', () => {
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
        if (!binding || !binding.ns.startsWith('timesheets')) continue;
        const key = call[3]!;
        // Keys built from a template are covered by the checks below.
        if (key.includes('${')) continue;
        if (lookup([...binding.ns.split('.'), ...key.split('.')]) === undefined) {
          missing.push(`${binding.ns}: ${key}`);
        }
      }
      expect(missing).toEqual([]);
    });
  }

  it('has text for every error code the services throw', () => {
    const codes = new Set<string>();
    for (const file of readdirSync(moduleSrc).filter((f) => f.endsWith('.ts'))) {
      if (file.endsWith('.test.ts')) continue;
      const source = readFileSync(join(moduleSrc, file), 'utf8');
      for (const m of source.matchAll(/'errors\.timesheets\.([A-Za-z]+)'/g)) codes.add(m[1]!);
    }
    expect(codes.size).toBeGreaterThan(15);
    const errors = en.errors as Record<string, string>;
    // The week's checks are thrown as `errors.timesheets.<code>`.
    for (const code of [
      'outsideWeek',
      'future',
      'notEmployed',
      'minutes',
      'duplicate',
      'dayTooLong',
      'noteTooLong',
    ]) {
      codes.add(code);
    }
    expect([...codes].filter((code) => typeof errors[code] !== 'string')).toEqual([]);
  });

  it('has words for every status, kind of day, access choice and weekday', () => {
    for (const s of [
      'not_started',
      'draft',
      'submitted',
      'sent_back',
      'rejected',
      'approved',
      'superseded',
      'not_submitted',
    ]) {
      expect(lookup(['timesheets', 'status', s]), s).toBeTruthy();
    }
    for (const k of [
      'working',
      'half_leave',
      'leave',
      'holiday',
      'weekly_off',
      'not_employed',
      'no_shift',
    ]) {
      expect(lookup(['timesheets', 'kind', k]), k).toBeTruthy();
    }
    for (const a of ['everyone', 'teams', 'closed']) {
      expect(lookup(['timesheets', 'projects', a]), a).toBeTruthy();
    }
    for (let d = 1; d <= 7; d += 1) {
      expect(lookup(['timesheets', 'settings', 'days', `d${d}`]), `d${d}`).toBeTruthy();
    }
  });
});
