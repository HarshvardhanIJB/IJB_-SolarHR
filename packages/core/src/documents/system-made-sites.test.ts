import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/*
 * Every place the code stores a document by itself (storeDocument, storeOwnedDocument) has to say
 * whether the system made the file: a file the system made passes `source: 'generated'` (or
 * 'signed'), which closes the document to user versions and makes consumers serve the system's
 * version (see system-versions.int.test.ts). A site that does not say so stores a person's own file
 * and has to be listed here with the reason. A new call site that is neither fails this test, so a
 * new module cannot store a system file the person it is about could overwrite without anyone
 * deciding it. The files below are found by reading the source, not by a list kept by hand.
 *
 * generateDocument, queueRender and signDocument store through core with source 'generated' or
 * 'signed' themselves, so their callers need no entry.
 */

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', '.next', 'dist', 'coverage', 'e2e', '__golden__']);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) sourceFiles(join(dir, entry.name), out);
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.(test|int\.test)\.tsx?$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

interface Site {
  file: string;
  fn: string;
  source: string | null;
}

function callSites(): Site[] {
  const sites: Site[] = [];
  for (const top of ['packages', 'apps']) {
    for (const path of sourceFiles(join(root, top))) {
      const text = readFileSync(path, 'utf8');
      for (const match of text.matchAll(/\b(storeDocument|storeOwnedDocument)\(/g)) {
        const before = text.slice(Math.max(0, match.index! - 30), match.index);
        if (/function\s+$/.test(before)) continue; // the definition
        let depth = 1;
        let i = match.index! + match[0].length;
        while (depth > 0 && i < text.length) {
          if (text[i] === '(') depth += 1;
          if (text[i] === ')') depth -= 1;
          i += 1;
        }
        const args = text.slice(match.index! + match[0].length, i);
        const source = /\bsource:\s*([^,\n}]+)/.exec(args)?.[1]?.trim() ?? null;
        sites.push({ file: relative(root, path), fn: match[1]!, source });
      }
    }
  }
  return sites;
}

/** Sites that store a person's own file (or demo and fixture data) and so stay open to their re-uploads. */
const USER_MADE: Record<string, string> = {
  'apps/web/src/server/resume-upload.ts': 'the candidate’s own resume, re-uploaded by them',
  'packages/modules/demo/src/story/chapters/hiring.ts': 'demo story: invented candidates’ resumes',
  'packages/modules/demo/src/story/chapters/joiners.ts': 'demo story: invented candidates’ resumes',
  'packages/modules/joining/src/fixtures.ts': 'test fixture data (resumes)',
  'packages/modules/joining/src/seed.ts': 'seed data: the joining policy files the HR team uploads',
  // The definitions themselves and core's own use.
  'packages/core/src/documents/service.ts': 'storeOwnedDocument passes its caller’s source through',
};

describe('every document the code stores by itself says who made the file', () => {
  const sites = callSites();

  it('finds the call sites (the scan itself works)', () => {
    expect(sites.length).toBeGreaterThan(15);
    expect(sites.some((site) => site.file.endsWith('payroll-outputs/src/payslips.ts'))).toBe(true);
  });

  it('has no site that stores a file without saying the system made it, unless it is listed as the person’s own', () => {
    const unexplained = sites
      .filter((site) => !site.source || !/^'(generated|signed)'$/.test(site.source))
      .filter((site) => !USER_MADE[site.file])
      .map((site) => `${site.file} (${site.fn}, source: ${site.source ?? 'not given'})`);
    expect(
      unexplained,
      'declare source: "generated" or list the file as user-made with a reason',
    ).toEqual([]);
  });

  it('keeps the list of user-made sites honest: a listed file with no such site is removed', () => {
    const files = new Set(sites.map((site) => site.file));
    expect(Object.keys(USER_MADE).filter((file) => !files.has(file))).toEqual([]);
  });
});
