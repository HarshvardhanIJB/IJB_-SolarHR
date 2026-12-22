import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { failedToLoad } from '../lib/load-error-kind';

/*
 * A page that says "not found" or "no access" when it has no data must first ask whether the load
 * simply failed, and then say that, with a retry.
 */
const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PAGES = [
  'compensation/structure-page.tsx',
  'offers/offer-workspace.tsx',
  'offers/candidate-offer.tsx',
  'org/position-record.tsx',
  'rules/pack-page.tsx',
  'rules/version-page.tsx',
  'rules/edit-version-page.tsx',
  'rules/signoff-page.tsx',
  'people/person-record.tsx',
  'hiring/opening-record.tsx',
  'hiring/requisition-record.tsx',
  'joining/welcome-page.tsx',
  'onboarding/candidate-onboarding.tsx',
];

const failed = (code?: string) => ({
  isLoadingError: true,
  error: code ? { data: { code } } : new TypeError('Failed to fetch'),
});

describe('a failed first load', () => {
  it('is told apart from "no access" and "not found"', () => {
    expect(failedToLoad(failed())).toBe(true);
    expect(failedToLoad(failed('INTERNAL_SERVER_ERROR'))).toBe(true);
    expect(failedToLoad(failed('UNAUTHORIZED'))).toBe(true);
    for (const code of ['FORBIDDEN', 'NOT_FOUND', 'BAD_REQUEST'])
      expect(failedToLoad(failed(code))).toBe(false);
    expect(failedToLoad({ isLoadingError: false, error: null })).toBe(false);
  });

  it.each(PAGES)('%s asks before saying there is nothing', (page) => {
    expect(readFileSync(join(ROOT, page), 'utf8')).toMatch(/if \(failedToLoad\(\w+\)\)/);
  });
});
