import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/statutory.json';

/*
 * Every translation key the compliance screens use must exist in messages/en/statutory.json. Each
 * `useTranslations('ns')` binds a variable; a call `t('key')` is checked against the latest binding of
 * that variable above it. Keys built from a template must at least have their parent object. Every
 * error code the module's services throw must have text, and so must every problem a filing or a file
 * can have and every question for the consultant.
 */
const files = readdirSync(import.meta.dirname)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
  .map((f) => join(import.meta.dirname, f));

function lookup(path: string[]): unknown {
  let node: unknown = { statutory: en };
  for (const part of path) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

const moduleSrc = join(import.meta.dirname, '../../../../../packages/modules/statutory/src');

describe('statutory messages', () => {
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
        if (!binding || !binding.ns.startsWith('statutory')) continue;
        const key = call[3]!;
        if (key.includes('${')) {
          const prefix = key.slice(0, key.indexOf('${'));
          const parts = prefix.split('.');
          const stem = parts.pop() ?? '';
          const parent = lookup([...binding.ns.split('.'), ...parts.filter(Boolean)]);
          const ok =
            parent !== null &&
            typeof parent === 'object' &&
            (stem === '' || Object.keys(parent as object).some((k) => k.startsWith(stem)));
          if (!ok) missing.push(`${binding.ns}: ${key}`);
        } else if (lookup([...binding.ns.split('.'), ...key.split('.')]) === undefined) {
          missing.push(`${binding.ns}: ${key}`);
        }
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
      for (const m of source.matchAll(/'errors\.statutory\.([A-Za-z.]+)'/g)) codes.add(m[1]!);
    }
    expect(codes.size).toBeGreaterThan(20);
    const missing = [...codes].filter(
      (code) => typeof (en.errors as Record<string, unknown>)[code] !== 'string',
    );
    expect(missing).toEqual([]);
  });

  it('has words for every problem a filing or a file can have', () => {
    const members = readFileSync(join(moduleSrc, 'pure/members.ts'), 'utf8');
    const problems = [
      ...members
        .slice(members.indexOf('export type ProblemCode'))
        .split(';')[0]!
        .matchAll(/'([A-Z_]+)'/g),
    ].map((m) => m[1]!);
    expect(problems.length).toBeGreaterThan(4);
    for (const code of problems)
      expect((en.filing.problems as Record<string, string>)[code], code).toBeTruthy();
    const file = readFileSync(join(moduleSrc, 'pure/file.ts'), 'utf8');
    const codes = [
      ...file
        .slice(file.indexOf('export type FileProblemCode'))
        .split(';')[0]!
        .matchAll(/'([A-Z_]+)'/g),
    ].map((m) => m[1]!);
    expect(codes.length).toBeGreaterThan(10);
    for (const code of codes)
      expect((en.filing.fileProblem as Record<string, string>)[code], code).toBeTruthy();
  });

  it('has the text of every question for the consultant', () => {
    const constants = readFileSync(join(moduleSrc, 'constants.ts'), 'utf8');
    const block = constants.slice(constants.indexOf('CONSULTANT_QUESTIONS = ['));
    const ids = [...block.slice(0, block.indexOf(']')).matchAll(/'([A-Za-z]+)'/g)].map(
      (m) => m[1]!,
    );
    expect(ids.length).toBeGreaterThan(8);
    for (const id of ids) expect((en.questions as Record<string, string>)[id], id).toBeTruthy();
  });

  it('has words for every kind of obligation, status and register', () => {
    for (const k of ['pf', 'esi', 'pt', 'lwf', 'tds_deposit', 'tds_quarterly'])
      expect((en.kinds as Record<string, string>)[k], k).toBeTruthy();
    for (const k of ['upcoming', 'due_soon', 'overdue', 'filed', 'paid'])
      expect((en.status as Record<string, string>)[k], k).toBeTruthy();
    for (const k of ['wage', 'attendance', 'deductions', 'leave'])
      expect((en.registers.kinds as Record<string, string>)[k], k).toBeTruthy();
  });
});
