import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/attendance.json';
import { LOCATION_NOTICE_VERSION } from '../../../../../packages/modules/attendance/src/constants';
import { DAY_STATUSES } from '../../../../../packages/modules/attendance/src/engine/types';

/*
 * Every translation key the attendance screens use must exist in messages/en/attendance.json.
 * Each `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest
 * binding of that variable above it. Keys built from a template must at least have their parent
 * object. The engine's day statuses, flags and explanation codes must all have text too.
 */
const files = readdirSync(import.meta.dirname)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(import.meta.dirname, f));

function lookup(path: string[]): unknown {
  let node: unknown = { attendance: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe('attendance messages', () => {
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
        if (!binding || !binding.ns.startsWith('attendance')) continue;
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

  it('has text for every day status and every flag the engine can set', () => {
    const day = en.day as { status: Record<string, string>; flag: Record<string, string> };
    for (const status of DAY_STATUSES) expect(day.status[status], status).toBeTruthy();
    const types = readFileSync(
      join(import.meta.dirname, '../../../../../packages/modules/attendance/src/engine/types.ts'),
      'utf8',
    );
    const flagBlock = types.slice(
      types.indexOf('export type Flag'),
      types.indexOf('export interface ExplanationStep'),
    );
    for (const flag of flagBlock.matchAll(/'([a-z_]+)'/g))
      expect(day.flag[flag[1]!], flag[1]).toBeTruthy();
  });

  it('has an explanation for every code the engine writes', () => {
    const source = readFileSync(
      join(import.meta.dirname, '../../../../../packages/modules/attendance/src/engine/day.ts'),
      'utf8',
    );
    const codes = new Set([...source.matchAll(/step\(\s*'([a-z_]+)'/g)].map((m) => m[1]!));
    expect(codes.size).toBeGreaterThan(15);
    const explain = en.explain as Record<string, unknown>;
    for (const code of codes) expect(explain[code], code).toBeTruthy();
  });

  it('has text for every error code the services throw', () => {
    const dir = join(import.meta.dirname, '../../../../../packages/modules/attendance/src');
    const errors = en.errors as Record<string, string>;
    const codes = new Set<string>();
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts') && !x.includes('.test.'))) {
      for (const m of readFileSync(join(dir, f), 'utf8').matchAll(
        /'errors\.attendance\.([A-Za-z]+)'/g,
      )) {
        codes.add(m[1]!);
      }
    }
    expect(codes.size).toBeGreaterThan(20);
    for (const code of codes) expect(errors[code], code).toBeTruthy();
  });
});

describe('location notice', () => {
  it('is worded as its version says: a change of wording asks everyone to accept it again', () => {
    const n = en.locationNotice;
    const text = [n.title, n.stored, n.never, n.who, n.howLong, n.ifNotFlag, n.ifNotRefuse];
    const hash = createHash('sha256').update(JSON.stringify(text)).digest('hex');
    // Changed the wording? Raise LOCATION_NOTICE_VERSION and put the new pair here.
    expect([LOCATION_NOTICE_VERSION, hash]).toEqual([
      'v1',
      '510a6962c6019bc049bd044e699e3f1f987f7c0b1aefb1e59c578c97428f296b',
    ]);
  });
});
