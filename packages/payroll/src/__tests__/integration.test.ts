/**
 * INTEGRATION with the real seeded statutory packs (`statutoryBook()` from @solarhr/rules/packs,
 * all UNVERIFIED). Invented employees only. Asserts invariants and the absence of blocking issues
 * other than the known missing minimum-wage orders — never exact amounts, because the seeded
 * values will be corrected.
 */
import { describe, expect, it } from 'vitest';
import { statutoryBook } from '@solarhr/rules/packs';
import {
  computeEmployee,
  computeRun,
  replayRun,
  type EmployeeInput,
  type EmployeeResult,
} from '../index';
import { generateEmployee, prng } from './fixtures/generate';

const book = statutoryBook();
const STATES = ['MH', 'GJ', 'RJ', 'KA', 'TN', 'DL'];
const rand = prng(42);

// September 2026 (PF ceiling change on the 17th), October 2026, and November 2025 (Labour Codes
// in force on the 21st: wages_definition and wage_payment switch regime inside the month).
const employees: EmployeeInput[] = [
  ...Array.from({ length: 24 }, (_, i) =>
    generateEmployee(rand, i, { states: STATES, months: ['2026-09', '2026-10'] }),
  ),
  ...Array.from({ length: 12 }, (_, i) => {
    const e = generateEmployee(rand, 100 + i, { states: STATES, months: ['2025-11'] });
    return { ...e, tax: { ...e.tax, taxYearEnd: '2026-03-31' } };
  }),
].map((e, i) => ({
  ...e,
  scope: { ...e.scope, state: STATES[i % STATES.length] as string },
  // Seeded minimum-wage zone and skill keys exist only for Delhi's closed 2023 order.
  statutory: { ...e.statutory, minimumWage: { zone: 'all', skill: 'skilled' } },
}));

const isKnownGap = (i: EmployeeResult['issues'][number]) =>
  i.code === 'NO_RULE' && i.params.pack === 'minimum_wage';

describe('integration with the seeded statutory packs', () => {
  const result = computeRun(book, { runId: 'INT-1', employees });

  it('no blocking issue except the missing minimum-wage orders', () => {
    const other = result.employees.flatMap((r) =>
      r.issues
        .filter((i) => i.severity === 'blocking' && !isKnownGap(i))
        .map((i) => [r.employeeId, i.code, i.params]),
    );
    expect(other).toEqual([]);
    expect(result.employees.every((r) => r.issues.some(isKnownGap))).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it('every employee is otherwise computed: invariants hold', () => {
    for (const r of result.employees) {
      const by = (e: string) =>
        r.lines.filter((l) => l.effect === e).reduce((s, l) => s + l.amount, 0n);
      expect(r.lines.length).toBeGreaterThan(0);
      expect(r.totals.gross).toBe(by('earning'));
      expect(r.totals.deductions).toBe(by('deduction'));
      expect(r.totals.net).toBe(r.totals.gross - r.totals.deductions);
      expect(r.totals.net >= 0n).toBe(true);
    }
  });

  it('flags every unverified seeded version it used', () => {
    for (const r of result.employees) {
      const flagged = r.issues
        .filter((i) => i.code === 'RULE_UNVERIFIED')
        .map((i) => i.params.versionId);
      expect(flagged.sort()).toEqual([...r.pin.versionIds].sort());
    }
  });

  it('September 2026 splits PF at 17 Sep and November 2025 splits the wage definition at 21 Nov', () => {
    const sep = result.employees.find((r) => r.period.from === '2026-09-01' && r.facts.pf);
    expect(sep?.facts.pf?.segments).toBe(2);
    expect(sep?.pin.versionIds).toEqual(
      expect.arrayContaining(['pf.IN.2026-05-29', 'pf.IN.2026-09-17']),
    );
    const nov = result.employees.find((r) => r.period.from === '2025-11-01' && r.facts.pf);
    expect(nov?.facts.pf?.segments).toBe(2);
    expect(nov?.pin.versionIds).toEqual(
      expect.arrayContaining([
        'wages_definition.IN.old_act.2025-04-01',
        'wages_definition.IN.new_code.2025-11-21',
      ]),
    );
  });

  it('replays the run byte for byte from its pins', () => {
    expect(replayRun(book, { runId: 'INT-1', employees }, result).identical).toBe(true);
  });

  it('an employee without a minimum-wage check has no blocking issue at all', () => {
    const e = { ...(employees[0] as EmployeeInput) };
    const r = computeEmployee(book, { ...e, statutory: { ...e.statutory, minimumWage: null } });
    expect(r.issues.filter((i) => i.severity === 'blocking')).toEqual([]);
    expect(r.status).toBe('ok');
  });
});
