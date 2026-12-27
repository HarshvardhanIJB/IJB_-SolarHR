import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import home from '../../../messages/en/home.json';

/*
 * The approvals screen words a refusal through `home.errors.<module>_<code>`: every code an
 * offboarding approval handler can throw, from the handler or a helper it calls, has a text there
 * (the same guard as settlements' `approval-errors.test.ts`). Collected from the source, so a new
 * refusal in a handler fails here until it is worded for the approver.
 */

const src = join(import.meta.dirname, '../../../../../packages/modules/offboarding/src');

function functionText(file: string, declaration: string): string {
  const text = readFileSync(join(src, file), 'utf8');
  const start = text.indexOf(declaration);
  if (start < 0) throw new Error(`${declaration} not found in ${file}`);
  const open = text.indexOf('{', text.indexOf(')', start));
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  throw new Error(`${declaration} has no end in ${file}`);
}

const SOURCES: [file: string, declaration: string | null][] = [
  ['cases.ts', 'async function refuseSubject'],
  ['cases.ts', 'async function onApproved'],
  ['cases.ts', 'async function refuseWhileSetAside'],
  ['cases.ts', 'async function refuseWhoWithdrewSetAside'],
  ['cases.ts', 'const settle ='],
  ['absence/outcomes.ts', 'async function returnApproved'],
  ['absence/pay.ts', 'async function approved'],
  ['absence/pay.ts', 'function refuseSettledMonth'],
  ['absence/outcomes.ts', 'async function requireDaysDecided'],
  ['absence/shared.ts', 'export async function requireKnownDays'],
  ['absence/shared.ts', 'export async function countedServed'],
  ['absence/shared.ts', 'export async function requireStillAway'],
  ['changes.ts', 'async function onApproved'],
  ['changes.ts', 'async function applyWithdrawal'],
  ['changes.ts', 'async function applyNewDate'],
  ['changes.ts', 'export async function restoreAccess'],
  ['changes.ts', 'const closeChange ='],
  ['apply.ts', null],
  ['load.ts', 'export function refuseFutureDeath'],
  ['notice-choices.ts', 'export async function refuseUnpaidInLieu'],
  ['policy.ts', null],
];

function handlerCodes(): string[] {
  const codes = new Set<string>();
  for (const [file, declaration] of SOURCES) {
    const text = declaration
      ? functionText(file, declaration)
      : readFileSync(join(src, file), 'utf8');
    for (const m of text.matchAll(/'errors\.offboarding\.(\w+)'/g)) codes.add(m[1]!);
  }
  // The change handler refuses with `errors.offboarding.${block}` for each block of `changeBlock`.
  for (const m of functionText('pure/stages.ts', 'export function changeBlock').matchAll(
    /return '(\w+)'/g,
  ))
    codes.add(m[1]!);
  return [...codes].sort();
}

describe('offboarding approval refusals are worded for the approver', () => {
  const texts = home.errors as Record<string, string>;
  const codes = handlerCodes();

  it('finds the refusals of the handlers, the seat taken and the payroll lock among them', () => {
    expect(codes).toEqual(
      expect.arrayContaining([
        'notApprover',
        'ownDecision',
        'seatTaken',
        'positionClosed',
        'payrollLocked',
        'settlementMoved',
        'lastDayPassed',
      ]),
    );
  });

  it('has a home.errors text for every one of them', () => {
    const missing = codes.filter((code) => !texts[`offboarding_${code}`]);
    expect(missing).toEqual([]);
  });
});
