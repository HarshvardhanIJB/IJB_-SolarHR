import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/*
 * A file stored with no source is the system's (storeDocument fails closed): the document takes no
 * version from a person and consumers are served the system's version. Only a person's own file is
 * stored with `source: 'upload'`, named explicitly, and every such site has to be listed here with
 * the reason. A module that stores a system file needs to do nothing; a module (or a copy-paste)
 * that claims a file is the person's own fails this test until someone decides it is. The sites
 * are found by reading the source, not from a list kept by hand.
 *
 * generateDocument, queueRender and signDocument store through core with source 'generated' or
 * 'signed' themselves. Versions from a person arrive only through requestUpload / completeUpload,
 * requestOwnedUpload and storeOwnedDocument (which stores 'upload').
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

/** Sites that store a person's own file (or demo and fixture data standing for one), with the reason. */
const PERSONS_OWN_FILE: Record<string, string> = {
  'apps/web/src/server/resume-upload.ts': 'the candidate’s own resume, re-uploaded by them',
  'packages/modules/demo/src/story/chapters/hiring.ts': 'demo story: invented candidates’ resumes',
  'packages/modules/demo/src/story/chapters/joiners.ts': 'demo story: invented candidates’ resumes',
  'packages/modules/joining/src/fixtures.ts': 'test fixture data (resumes)',
  'packages/modules/learning/src/records.ts':
    'a person’s own certificate filed from bytes in hand (the demo story); the screens upload the same file as an upload',
  'packages/modules/joining/src/seed.ts': 'seed data: the joining policy files the HR team uploads',
  'packages/core/src/documents/service.ts':
    'storeOwnedDocument: bytes a person sent through a client-driven path',
};

describe('only a person’s own file is stored as theirs', () => {
  const sites = callSites();

  it('finds the call sites (the scan itself works)', () => {
    expect(sites.length).toBeGreaterThan(15);
    expect(sites.some((site) => site.file.endsWith('payroll-outputs/src/payslips.ts'))).toBe(true);
  });

  it('has no site that claims a file is the person’s own unless it is listed with a reason', () => {
    const unexplained = sites
      .filter((site) => site.source !== null && /upload/.test(site.source))
      .filter((site) => !PERSONS_OWN_FILE[site.file])
      .map((site) => `${site.file} (${site.fn}, source: ${site.source})`);
    expect(
      unexplained,
      'a system file needs no source; list the file only if it is a person’s own',
    ).toEqual([]);
  });

  it('keeps the list honest: a listed file that no longer stores a person’s own file is removed', () => {
    const own = new Set(
      sites
        .filter((site) => site.source !== null && /upload/.test(site.source))
        .map((site) => site.file),
    );
    expect(Object.keys(PERSONS_OWN_FILE).filter((file) => !own.has(file))).toEqual([]);
  });
});
