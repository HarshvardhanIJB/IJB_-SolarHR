import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import home from '../../../messages/en/home.json';

/*
 * The approvals screen words a refusal through `home.errors.<module>_<code>`: every code the
 * extra-work approval can throw, from its handlers or a helper they call, has a text there (the same
 * guard as offboarding's). Collected from the source.
 */

const source = readFileSync(
  join(import.meta.dirname, '../../../../../packages/modules/attendance/src/duty.ts'),
  'utf8',
);
const HANDLERS = [
  'async function assertWithinCeiling',
  'async function beforeDutyApproval',
  'async function applyApproval',
  'async function settle(',
];

function functionText(declaration: string): string {
  const start = source.indexOf(declaration);
  if (start < 0) throw new Error(`${declaration} not found`);
  // To the closing brace that stands at the start of a line.
  return source.slice(start, source.indexOf('\n}\n', start));
}

describe('extra-work approval refusals are worded for the approver', () => {
  const codes = [
    ...new Set(
      HANDLERS.flatMap((h) =>
        [...functionText(h).matchAll(/'errors\.attendance\.(\w+)'/g)].map((m) => m[1]!),
      ),
    ),
  ];

  it('finds them, the quarterly ceiling among them', () => {
    expect(codes).toEqual(
      expect.arrayContaining(['dutyOverQuarter', 'dutyPeriodClosed', 'dutyNoClaim']),
    );
  });

  it('has a home.errors text for every one of them', () => {
    const texts = home.errors as Record<string, string>;
    expect(codes.filter((code) => !texts[`attendance_${code}`])).toEqual([]);
  });
});
