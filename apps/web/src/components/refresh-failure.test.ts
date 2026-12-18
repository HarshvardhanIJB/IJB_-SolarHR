import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/*
 * A screen that has its data must keep it when a background refresh fails (`isError` is true with
 * the old `data` still there). Only a first load that failed (`isLoadingError`) may replace the
 * content; a failed refresh shows its error above what is on screen. The shapes below are the ones
 * that threw the loaded content away:
 *   loading ? skeleton : x.isError ? <error> : <content>      (else-branch ternary)
 *   if (x.isError) return <error>                              (early return)
 *   if (x.isError || !x.data) return <error>                   (record page)
 *   {x.isError ? <error> : <content>}                          (JSX ternary)
 * The pages that remain are redirects that hold no data, or have a reason noted here. The leave
 * screens are checked on their own branch.
 */
const ROOT = fileURLToPath(new URL('.', import.meta.url));
const SKIP_DIRS = new Set(['leave']);
const ALLOWED = new Map<string, string>([
  ['offboarding/change-redirect.tsx', 'a redirect: nothing loaded to keep'],
  ['payroll-outputs/bank-file-redirect.tsx', 'a redirect: nothing loaded to keep'],
  ['statutory/challan-redirect.tsx', 'a redirect: nothing loaded to keep'],
  ['assets/clearances-page.tsx', 'ClearanceRequestRedirect: a redirect'],
  ['onboarding/offer-link.tsx', 'a link that hides when its lookup fails'],
  ['org/hierarchy-import.tsx', 'the import wizard has no banner slot'],
  ['compensation/designer-page.tsx', 'inside "no data was loaded"'],
]);
const SHAPES: [RegExp, string][] = [
  [/:\s*[\w.]+\.isError\s*\?/, 'an isError ternary as the else-branch of a loading ternary'],
  [/if \([\w.]+\.isError\)/, 'an early return on isError'],
  [/[\w.]+\.isError\s*\|\|\s*!/, 'an early return on isError or no data'],
  [/\{[\w.]+\.isError\s*\?\s*\(/, 'a JSX ternary on isError'],
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return SKIP_DIRS.has(name) ? [] : sources(path);
    return name.endsWith('.tsx') ? [path] : [];
  });
}

describe('a failed refresh keeps the screen', () => {
  it('no screen throws its loaded content away on isError', () => {
    const found: string[] = [];
    for (const path of sources(ROOT)) {
      const name = relative(ROOT, path);
      if (ALLOWED.has(name)) continue;
      readFileSync(path, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          for (const [re, why] of SHAPES)
            if (re.test(line)) found.push(`${name}:${i + 1}: ${why}: ${line.trim()}`);
        });
    }
    expect(found).toEqual([]);
  });

  it('the allowed files still exist (remove an entry when its file goes)', () => {
    for (const name of ALLOWED.keys()) expect(statSync(join(ROOT, name)).isFile()).toBe(true);
  });
});
