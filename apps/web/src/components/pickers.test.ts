import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/*
 * A picker whose screen ignores an empty value, or fills a default back in, must not offer "Clear":
 * the button would do nothing. Such a picker says `clearable={false}`.
 */
const ROOT = fileURLToPath(new URL('.', import.meta.url));

/** Screens where every date and month is always needed. */
const ALWAYS_NEEDED = [
  'leave/lop-page.tsx',
  'leave/team-page.tsx',
  'payroll-run/runs-page.tsx',
  'payroll-outputs/reports-page.tsx',
  'settlements/bonus-pages.tsx',
  'settlements/gratuity-page.tsx',
];
/** An empty value ignored (`d && set(d)`) or refilled (`?? today`). */
const IGNORES_EMPTY = [
  /onValueChange=\{\(\w+\)\s*=>\s*\w+\s*&&/,
  /onValueChange=\{\(\w+\)\s*=>[^}]*\?\?\s*(today|todayISO\(\))/,
];
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith('.tsx') ? [path] : [];
  });
}

/** Each picker element of a file, from its opening tag to the `/>` that closes it. */
function pickers(text: string): string[] {
  return [...text.matchAll(/<(DatePicker|MonthPicker|DateField)\b[\s\S]*?\/>/g)].map((m) => m[0]);
}

describe('a picker that cannot be empty offers no Clear', () => {
  it('where the screen ignores or refills an empty value', () => {
    const found: string[] = [];
    for (const path of sources(ROOT)) {
      const name = relative(ROOT, path);
      for (const element of pickers(readFileSync(path, 'utf8')))
        if (IGNORES_EMPTY.some((re) => re.test(element)) && !element.includes('clearable={false}'))
          found.push(`${name}: ${element.split('\n')[0]}`);
    }
    expect(found).toEqual([]);
  });

  it('on the screens where a date or month is always needed', () => {
    for (const name of ALWAYS_NEEDED) {
      // The loss-of-pay correction dialog's work day starts empty and may be cleared.
      const elements = pickers(readFileSync(join(ROOT, name), 'utf8')).filter(
        (element) => !(name === 'leave/lop-page.tsx' && element.includes('max={today}')),
      );
      expect(elements.length, name).toBeGreaterThan(0);
      for (const element of elements) expect(element, name).toContain('clearable={false}');
    }
  });
});

describe('"today" comes from the organisation', () => {
  it('no screen asks the browser’s clock for today', () => {
    const found = sources(ROOT)
      .filter((path) => /\btodayISO\(\)/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(ROOT, path));
    expect(found).toEqual([]);
  });

  it('the app hands its today to the pickers', () => {
    expect(readFileSync(join(ROOT, 'org-today.tsx'), 'utf8')).toContain(
      '<PickerToday today={today}>',
    );
  });

  it('a date of birth cannot be chosen in the future', () => {
    for (const name of ['people/profile-tab.tsx', 'records/request-form.tsx']) {
      const text = readFileSync(join(ROOT, name), 'utf8');
      expect(text, name).toMatch(/max(=\{orgToday\}|: today)/);
    }
  });
});
