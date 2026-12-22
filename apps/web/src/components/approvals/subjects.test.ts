import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * The subject rule (the person a request is about never approves it) rests on every module saying
 * who its requests are about. Each `defineApprovalEntity` call in product code must declare
 * `subject: 'person' | 'optional' | 'none'` as a top-level property, and a `none` must carry a
 * written `noSubjectReason`, so "about nobody" is a stated decision a reviewer reads. For `person`
 * the engine refuses a request without `facts.subjectId` (core `subject.test.ts`), so a module
 * that forgets it fails its own tests the first time it creates a request.
 *
 * Entities are keyed on their entity type string: a constant name is resolved in its own package
 * (three modules each have an `ADJUSTMENT_ENTITY`). Scans packages/core, every module and apps/*.
 */

const root = resolve(import.meta.dirname, '../../../../..');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/** The call's object literal, reduced to its top level: nested objects, calls and functions removed. */
function topLevel(text: string, from: number): string {
  const start = text.indexOf('{', from);
  let depth = 0;
  let out = '';
  for (let i = start; i < text.length; i += 1) {
    const c = text[i]!;
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      if (depth === 1) out += text.slice(i, j + 1);
      i = j;
      continue;
    }
    if (c === '{' || c === '(' || c === '[') {
      depth += 1;
      continue;
    }
    if (c === '}' || c === ')' || c === ']') {
      depth -= 1;
      if (depth === 0) return out;
      continue;
    }
    if (depth === 1) out += c;
  }
  return out;
}

interface Declared {
  file: string;
  entityType: string;
  subject: string | null;
  reason: string | null;
}

function packageDirs(): string[] {
  const list = (dir: string) => readdirSync(join(root, dir)).map((name) => join(root, dir, name));
  return [
    join(root, 'packages/core/src'),
    ...list('packages/modules').map((dir) => join(dir, 'src')),
    ...list('apps').map((dir) => join(dir, 'src')),
  ];
}

function declarations(): Declared[] {
  const found: Declared[] = [];
  for (const dir of packageDirs()) {
    let files: string[];
    try {
      files = sourceFiles(dir);
    } catch {
      continue;
    }
    const texts = new Map(files.map((f) => [f, readFileSync(f, 'utf8')]));
    const constants = new Map<string, string>();
    for (const text of texts.values()) {
      for (const m of text.matchAll(
        /(?:export )?const ([A-Z][A-Z0-9_]+)\s*(?::\s*string)?\s*=\s*'([a-z_]+\.[a-z_]+)'/g,
      )) {
        constants.set(m[1]!, m[2]!);
      }
    }
    for (const [file, text] of texts) {
      if (/approvals\/(registry|test-fixture)\.ts$/.test(file)) continue;
      for (const call of text.matchAll(/defineApprovalEntity\(\{/g)) {
        const props = topLevel(text, call.index!);
        const ref = /\bentityType:\s*([A-Za-z_]+|'[^']+')/.exec(props)?.[1] ?? '?';
        const entityType = ref.startsWith("'") ? ref.slice(1, -1) : (constants.get(ref) ?? ref);
        found.push({
          file: file.slice(root.length + 1),
          entityType,
          subject: /\bsubject:\s*'([a-z]+)'/.exec(props)?.[1] ?? null,
          reason: /\bnoSubjectReason:\s*(['"])((?:\\.|(?!\1).)*)\1/.exec(props)?.[2] ?? null,
        });
      }
    }
  }
  return found;
}

/** Every entity whose requests are about one person (see docs/handoffs/approval-subject-rule.md). */
const ABOUT_A_PERSON: Record<string, 'person' | 'optional'> = {
  'leave.request': 'person',
  'leave.cancellation': 'person',
  'leave.adjustment': 'person',
  'attendance.regularisation': 'person',
  'attendance.holiday_work': 'person',
  'period_close.overtime': 'person',
  'period_close.adjustment': 'person',
  'payroll.adjustment': 'person',
  'payroll.hold': 'person',
  'expenses.claim': 'person',
  'expenses.emergency_claim': 'person',
  'travel.trip': 'person',
  'travel.actuals': 'person',
  'joining.conversion': 'person',
  'joining.probation_decision': 'person',
  'people.identifier_change': 'person',
  'people.bank_change': 'person',
  'compensation.pay_assignment': 'person',
  'compensation.contribution_setting': 'person',
  'compensation.allowance_exception': 'person',
  'org.position_change': 'optional',
};

/** About a candidate, who has no person record until conversion: accepted as `none` for now. */
const CANDIDATES = [
  'recruitment.hiring_decision',
  'offers.offer_version',
  'offers.offer_withdrawal',
];

describe('approval entities declare who their requests are about', () => {
  const all = declarations();
  const byType = new Map(all.map((d) => [d.entityType, d]));

  it('finds the approval entities in the source, each type once, by its type string', () => {
    expect(all.length).toBeGreaterThan(30);
    for (const d of all) expect(d.entityType, d.file).toMatch(/^[a-z][a-z0-9_]*\.[a-z0-9_.]+$/);
    expect(new Set(all.map((d) => d.entityType)).size).toBe(all.length);
    // The three adjustment entities share a constant name but are three entities.
    for (const type of ['leave.adjustment', 'period_close.adjustment', 'payroll.adjustment']) {
      expect(byType.has(type), type).toBe(true);
    }
  });

  it('every entity declares subject person, optional or none', () => {
    const missing = all
      .filter((d) => d.subject === null || !['person', 'optional', 'none'].includes(d.subject))
      .map((d) => `${d.file}: ${d.entityType} (${d.subject ?? 'no subject'})`);
    expect(missing).toEqual([]);
  });

  it('every none says why, in words', () => {
    const silent = all
      .filter((d) => d.subject === 'none' && (d.reason ?? '').trim().length < 15)
      .map((d) => `${d.file}: ${d.entityType}`);
    expect(silent).toEqual([]);
  });

  it('keeps every entity about a person declared as such', () => {
    for (const [type, kind] of Object.entries(ABOUT_A_PERSON)) {
      expect(byType.get(type)?.subject, type).toBe(kind);
    }
  });

  it('accepts none for candidate entities only with the stated reason', () => {
    for (const type of CANDIDATES) {
      const d = byType.get(type);
      expect(d?.subject, type).toBe('none');
      expect(d?.reason, type).toBe(
        'candidates are not people records until conversion; internal applicants are an open item',
      );
    }
  });

  it('reads only top-level properties of the declaration', () => {
    const text = `defineApprovalEntity({ entityType: 'a.b', onApproved: () => f({ subject: 'person' }) })`;
    expect(/\bsubject:/.test(topLevel(text, 0))).toBe(false);
    expect(topLevel(text, 0)).toContain("entityType: 'a.b'");
  });
});
