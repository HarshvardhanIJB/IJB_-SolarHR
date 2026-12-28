import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COMPANY_DOCUMENT_OWNERS, PERSON_DOCUMENT_OWNERS } from './person-links';

/*
 * A legal hold on a person, and the person's file, find documents through the view
 * `document_persons`. This reads every place a document is filed under an owner type and fails
 * for one nobody has said is about a person or about the company.
 */

const root = fileURLToPath(new URL('../../../../', import.meta.url));

const sources = (dir: string): string[] => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (entry === 'node_modules' || entry === '.next') return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry) &&
      !/(\.test|\.fixture|testing|fixtures|test-support)\.tsx?$/.test(entry)
      ? [path]
      : [];
  });
};

const PACKAGES = [
  'packages/core/src',
  'apps/web/src',
  'apps/worker/src',
  ...readdirSync(join(root, 'packages/modules')).map((name) => `packages/modules/${name}/src`),
];

/** `OWNER = 'a.b'` and `AUDIT = { key: 'a.b' }` constants of some files. */
function constantsOf(files: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const [, name, value] of text.matchAll(
      /\bconst (\w+)(?::\s*string)?\s*=\s*'([a-z_]+(?:\.[a-z_]+)+)'/g,
    )) {
      found.set(name!, value!);
    }
    for (const [, name, body] of text.matchAll(/\bconst (\w+)\s*=\s*\{([^{}]*)\}/g)) {
      for (const [, key, value] of body!.matchAll(/(\w+):\s*'([a-z_]+(?:\.[a-z_]+)+)'/g)) {
        found.set(`${name}.${key}`, value!);
      }
    }
  }
  return found;
}

/** Owner types written as something other than a string constant. */
const NAMED_ELSEWHERE: Record<string, string> = {
  'legalEntitiesResource.type': 'core.legal_entity',
};

/** A value handed on from somewhere else, or a schema: it names no new owner type. */
const PASSED_ON =
  /^(input|target|requested|existing|document|documents|claimed|row|request|values|intent|documentUploadIntents|z|string|text|options|owner|data)\b/;

function filedUnder(): { types: Set<string>; unknown: string[] } {
  const files = PACKAGES.map((dir) => sources(join(root, dir)));
  const everywhere = constantsOf(files.flat());
  const types = new Set<string>();
  const unknown: string[] = [];
  for (const own of files) {
    const local = constantsOf(own);
    for (const file of own) {
      const text = readFileSync(file, 'utf8');
      const uses = [
        ...text.matchAll(/\bownerEntityType:\s*('[^']*'|[A-Za-z_][\w.]*)/g),
        ...text.matchAll(/\bregisterDocumentOwner\(\s*('[^']*'|[A-Za-z_][\w.]*)/g),
      ];
      for (const [, expression] of uses) {
        const value = expression!.startsWith("'")
          ? expression!.slice(1, -1)
          : (NAMED_ELSEWHERE[expression!] ?? local.get(expression!) ?? everywhere.get(expression!));
        if (value) types.add(value);
        else if (!PASSED_ON.test(expression!) && expression !== 'ownerEntityType') {
          unknown.push(`${file.slice(root.length)}: ${expression}`);
        }
      }
    }
  }
  return { types, unknown };
}

describe('document owner types and the person they are about', () => {
  const known = new Set<string>([...PERSON_DOCUMENT_OWNERS, ...COMPANY_DOCUMENT_OWNERS]);

  it('has every owner type a document is filed under in one of the two lists', () => {
    const { types, unknown } = filedUnder();
    expect(types.size).toBeGreaterThan(20);
    expect(unknown).toEqual([]);
    expect([...types].filter((type) => !known.has(type)).sort()).toEqual([]);
  });

  const migrations = join(root, 'packages/db/migrations');
  /** The migrations, oldest first, comments out so a semicolon or a name in one counts for nothing. */
  const inOrder = () =>
    readdirSync(migrations)
      .filter((name) => name.endsWith('.sql'))
      .sort()
      .map((name) => readFileSync(join(migrations, name), 'utf8').replace(/^\s*--(?!>).*$/gm, ''));
  /**
   * One statement as it is in force: the last migration that makes or replaces it, from its opening
   * words to the next end of statement.
   */
  const statement = (opening: RegExp, end: string) => {
    const sql = inOrder()
      .filter((text) => opening.test(text))
      .at(-1);
    expect(sql, `no migration has ${opening.source}`).toBeDefined();
    const from = sql!.search(opening);
    return sql!.slice(from, sql!.indexOf(end, from));
  };

  it('has a branch in the view for every owner type that is about one person', () => {
    const view = statement(/CREATE (OR REPLACE )?VIEW document_persons\b/, ';');
    expect(view).not.toContain('CREATE FUNCTION');
    expect(PERSON_DOCUMENT_OWNERS.filter((type) => !view.includes(`'${type}'`))).toEqual([]);
  });

  it('tells the hold function the same owner types as the two lists', () => {
    const list = statement(/CREATE (OR REPLACE )?FUNCTION document_owner_is_mapped\b/, '$$;');
    const inSql = [...list.matchAll(/'([a-z_]+\.[a-z_]+)'/g)].map((m) => m[1]!).sort();
    expect(inSql).toEqual([...known].sort());
  });
});
