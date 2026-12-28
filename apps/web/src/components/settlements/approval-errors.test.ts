import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import home from '../../../messages/en/home.json';

/*
 * The approvals screen words a refusal through `home.errors.<module>_<code>` (useHomeErrorText);
 * a code without one reads "Something went wrong" and the approver cannot tell what to do
 * (WP-37 review 9). Every code a payroll-run or settlements approval handler can throw, from the
 * handler itself or a helper it calls, has a text there. Collected from the source, so a new
 * refusal in a handler fails here until it is worded for the approver.
 */

const modules = join(import.meta.dirname, '../../../../../packages/modules');

/** A function's source, from its declaration to its closing brace. */
function functionText(file: string, declaration: string): string {
  const text = readFileSync(join(modules, file), 'utf8');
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

/** The approval handlers of both modules and the helpers they call that can refuse. */
const SOURCES: [file: string, declaration: string | null][] = [
  ['payroll-run/src/holds.ts', 'export function registerHoldApproval'],
  ['payroll-run/src/release-check.ts', 'export async function guardRelease'],
  ['payroll-run/src/adjustments.ts', 'export function registerAdjustmentApproval'],
  ['payroll-run/src/stages.ts', 'export function registerStageApprovals'],
  ['payroll-run/src/stages.ts', 'async function move('],
  ['payroll-run/src/pure/states.ts', 'export function refuseActor'],
  ['settlements/src/approvals.ts', null],
  ['settlements/src/gates.ts', 'export async function refuseBlocked'],
  ['settlements/src/settlements.ts', 'export async function refuseNoticeRunning'],
  ['settlements/src/settlements.ts', 'export async function refuseStale'],
  ['settlements/src/settlements.ts', 'export async function staleOf'],
  ['settlements/src/pure/states.ts', 'export function refuseActor'],
  ['settlements/src/bonus.ts', 'export function registerBonusApproval'],
];

function handlerCodes(): string[] {
  const codes = new Set<string>();
  for (const [file, declaration] of SOURCES) {
    const text = declaration
      ? functionText(file, declaration)
      : readFileSync(join(modules, file), 'utf8');
    for (const m of text.matchAll(/'errors\.((?:payrollRun|settlements)(?:\.[A-Za-z]+)+)'/g))
      codes.add(m[1]!);
  }
  return [...codes].sort();
}

describe('approval refusals are worded for the approver', () => {
  const texts = home.errors as Record<string, string>;
  const codes = handlerCodes();

  it('finds the refusals of the handlers, the hold on a release among them', () => {
    expect(codes).toEqual(
      expect.arrayContaining([
        'payrollRun.holdOnRelease',
        'payrollRun.holdRunMovedOn',
        'payrollRun.releaseChanged',
        'payrollRun.runChanged',
        'payrollRun.stage.approverActedBefore',
        'payrollRun.stage.ownPayment',
        'settlements.ownBonusRun',
        'settlements.ownSettlement',
      ]),
    );
  });

  it('has a home.errors text for every one of them', () => {
    const missing = codes.filter((code) => !texts[code.replace(/\./g, '_')]);
    expect(missing).toEqual([]);
  });
});
