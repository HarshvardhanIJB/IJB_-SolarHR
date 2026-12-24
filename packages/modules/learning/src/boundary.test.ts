import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * POSH awareness training is an ordinary training here. The confidential complaints module is not
 * part of this one: nothing here imports it or names its tables.
 */
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name))
      : entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')
        ? [join(dir, entry.name)]
        : [],
  );

describe('learning stays away from confidential matters', () => {
  it('imports nothing of the helpdesk and names none of its tables', () => {
    const sources = files(import.meta.dirname);
    expect(sources.length).toBeGreaterThan(15);
    for (const file of sources) {
      const source = readFileSync(file, 'utf8');
      // By pattern, not by table name: the helpdesk's own boundary test allows no file to name them.
      expect(source, file).not.toMatch(
        /module-helpdesk|schema\/helpdesk|\bcommittee|\bconfidential[A-Z_]|\bcase[A-Z_]\w/,
      );
    }
  });
});
