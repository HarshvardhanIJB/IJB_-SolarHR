import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/periodClose.json';
import { PERIOD_STATUSES } from '../../../../../packages/modules/period-close/src/pure/states';

/*
 * Every translation key the period-close screens use must exist in messages/en/periodClose.json.
 * Each `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest
 * binding of that variable above it. Keys built from a template must at least have their parent
 * object. The statuses, check keys, issue kinds and every error code the services throw must have
 * text too.
 */
const files = readdirSync(import.meta.dirname)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(import.meta.dirname, f));

function lookup(path: string[]): unknown {
  let node: unknown = { periodClose: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const moduleSrc = join(import.meta.dirname, '../../../../../packages/modules/period-close/src');

describe('period close messages', () => {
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
        if (!binding || !binding.ns.startsWith('periodClose')) continue;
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

  it('has text for every period status, group state and member state', () => {
    for (const status of PERIOD_STATUSES) expect(en.period.status[status], status).toBeTruthy();
    for (const state of ['confirmed', 'partial', 'ready', 'waiting', 'empty'])
      expect((en.verification.group as Record<string, string>)[state], state).toBeTruthy();
    for (const state of ['confirmed', 'stale', 'unconfirmed'])
      expect((en.verification.member as Record<string, string>)[state], state).toBeTruthy();
  });

  it('has a title and a text for every pre-close check the service can list', () => {
    const source = readFileSync(join(moduleSrc, 'checks.ts'), 'utf8');
    const block = source.slice(
      source.indexOf('export type CheckKey'),
      source.indexOf('export interface CheckItem'),
    );
    const keys = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
    expect(keys.length).toBeGreaterThan(6);
    for (const key of keys) {
      const entry = (en.close.check as Record<string, { title: string; text: string }>)[key];
      expect(entry?.title, key).toBeTruthy();
      expect(entry?.text, key).toBeTruthy();
    }
  });

  it('has a short and a long text for every kind of unresolved item', () => {
    const source = readFileSync(join(moduleSrc, 'state.ts'), 'utf8');
    const block = source.slice(
      source.indexOf('export type IssueKind'),
      source.indexOf('export interface Issue '),
    );
    const kinds = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
    expect(kinds.length).toBe(6);
    for (const kind of kinds) {
      expect((en.days.issue as Record<string, string>)[kind], kind).toBeTruthy();
      expect((en.days.issueLong as Record<string, string>)[kind], kind).toBeTruthy();
    }
  });

  it('has text for every error code the services throw', () => {
    const codes = new Set<string>();
    for (const file of readdirSync(moduleSrc).filter(
      (f) => f.endsWith('.ts') && !f.includes('.test.'),
    )) {
      for (const m of readFileSync(join(moduleSrc, file), 'utf8').matchAll(
        /'errors\.periodClose\.([A-Za-z]+)'/g,
      ))
        codes.add(m[1]!);
    }
    expect(codes.size).toBeGreaterThan(15);
    for (const code of codes)
      expect((en.errors as Record<string, string>)[code], code).toBeTruthy();
  });

  it('keeps key names out of the words themselves', () => {
    const walk = (node: unknown, trail: string): string[] =>
      typeof node === 'string'
        ? /\b(periodClose|attendance|errors)\.[a-z]/i.test(node)
          ? [trail]
          : []
        : Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
            walk(v, `${trail}.${k}`),
          );
    expect(walk(en, 'periodClose')).toEqual([]);
  });
});
