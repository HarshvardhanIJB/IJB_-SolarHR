import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * The subject rule (the person a request is about never approves it) rests on every module saying
 * who its requests are about. Each `defineApprovalEntity` call in product code must declare
 * `subject: 'person' | 'optional' | 'none'`; for `person` the engine refuses a request without
 * `facts.subjectId` (core `subject.test.ts`), so a module that forgets it fails its own tests the
 * first time it creates a request. A new approval entity without the declaration fails here.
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

/** The object literal passed to the call starting at `at` (its `{` … matching `}`). */
function objectAt(text: string, at: number): string {
  const start = text.indexOf('{', at);
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return text.slice(start);
}

interface Declared {
  file: string;
  entityType: string;
  subject: string | null;
}

function declarations(): Declared[] {
  const dirs = [
    join(root, 'packages/core/src'),
    ...readdirSync(join(root, 'packages/modules')).map((m) =>
      join(root, 'packages/modules', m, 'src'),
    ),
  ];
  const found: Declared[] = [];
  for (const dir of dirs) {
    let files: string[];
    try {
      files = sourceFiles(dir);
    } catch {
      continue;
    }
    for (const file of files) {
      if (/approvals\/(registry|test-fixture)\.ts$/.test(file)) continue;
      const text = readFileSync(file, 'utf8');
      for (const call of text.matchAll(/defineApprovalEntity\(\{/g)) {
        const literal = objectAt(text, call.index!);
        const type = /entityType:\s*([A-Za-z_]+|'[^']+')/.exec(literal)?.[1] ?? '?';
        const subject = /\bsubject:\s*'([a-z]+)'/.exec(literal)?.[1] ?? null;
        found.push({ file: file.slice(root.length + 1), entityType: type, subject });
      }
    }
  }
  return found;
}

describe('approval entities declare who their requests are about', () => {
  const all = declarations();

  it('finds the approval entities in the source', () => {
    expect(all.length).toBeGreaterThan(30);
  });

  it('every entity declares subject person, optional or none', () => {
    const missing = all
      .filter((d) => d.subject === null || !['person', 'optional', 'none'].includes(d.subject))
      .map((d) => `${d.file}: ${d.entityType} (${d.subject ?? 'no subject'})`);
    expect(missing).toEqual([]);
  });

  it('keeps the entities about a person declared as such', () => {
    // A request about one employee must name them; changing one of these to `none` drops the rule.
    const person = all.filter((d) => d.subject === 'person').map((d) => d.entityType);
    for (const type of [
      'REQUEST_ENTITY',
      'CANCELLATION_ENTITY',
      'ADJUSTMENT_ENTITY',
      'REGULARISATION_ENTITY',
      'HOLIDAY_WORK_ENTITY',
      'OVERTIME_ENTITY',
      'HOLD_ENTITY',
      'CLAIM_ENTITY',
      'EMERGENCY_ENTITY',
      'PROBATION_APPROVAL',
      'CONVERSION_APPROVAL',
      'IDENTIFIER_CHANGE',
      'BANK_CHANGE',
      'PAY_ASSIGNMENT',
      'CONTRIBUTION_SETTING',
      'ALLOWANCE_EXCEPTION',
    ]) {
      expect(person, type).toContain(type);
    }
  });
});
