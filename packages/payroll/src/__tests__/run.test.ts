/** Run, establishment admin charges, error isolation and replay (frozen invented book). */
import { describe, expect, it } from 'vitest';
import {
  computeRun,
  replayEmployee,
  replayRun,
  toJson,
  type EmployeeInput,
  type RunInput,
} from '../index';
import { employee, fixedSalary, rs } from './fixtures/employees';
import { frozenBook } from './fixtures/frozen-book';

const book = frozenBook();

const run: RunInput = {
  runId: 'RUN-2026-08',
  employees: [
    employee('2026-08', { employeeId: 'INV-A' }),
    employee('2026-08', {
      employeeId: 'INV-B',
      salary: [fixedSalary({ basic: 9000, special: 3000 })],
    }),
    // Invalid: period ends before it starts → this employee is blocked, the run continues.
    {
      ...employee('2026-08', { employeeId: 'INV-BAD' }),
      period: { from: '2026-08-31', to: '2026-08-01', payDate: '2026-08-31' },
    },
    // A state with no rules → blocked with NO_RULE, the run continues.
    employee('2026-08', {
      employeeId: 'INV-ZZ',
      scope: { country: 'IN', state: 'ZZ', entity: 'INVCO' },
    }),
  ] as EmployeeInput[],
};

describe('payroll run', () => {
  const result = computeRun(book, run);

  it('isolates bad employees as blocked and computes the rest', () => {
    expect(result.employees.map((e) => [e.employeeId, e.status])).toEqual([
      ['INV-A', 'ok'],
      ['INV-B', 'ok'],
      ['INV-BAD', 'blocked'],
      ['INV-ZZ', 'blocked'],
    ]);
    expect(result.employees[2]?.issues[0]).toMatchObject({
      code: 'INVALID_INPUT',
      severity: 'blocking',
    });
    expect(result.totals).toMatchObject({ employees: 4, blocked: 2 });
  });

  it('run totals are the sum of employee totals', () => {
    const sum = (k: 'gross' | 'deductions' | 'net') =>
      result.employees.reduce((s, e) => s + e.totals[k], 0n);
    expect(result.totals.gross).toBe(sum('gross'));
    expect(result.totals.deductions).toBe(sum('deductions'));
    expect(result.totals.net).toBe(sum('net'));
  });

  it('PF admin charges per establishment with the invented ₹300 minimum', () => {
    // EPF wages: INV-A 14,000 (capped) + INV-B 12,000 = 26,000 → 0.6 % = 156 → minimum 300.
    // Employee shares 84 + 72 = 156 → establishment top-up 144.
    expect(result.establishments).toHaveLength(1);
    expect(result.establishments[0]).toMatchObject({
      entity: 'INVCO',
      totalEpfWages: rs(26000),
      adminCharges: rs(300),
      employeeShares: rs(156),
      topUp: rs(144),
    });
    expect(result.totals.employerCostWithEstablishment).toBe(result.totals.employerCost + rs(144));
  });

  it('the combined pin covers every employee and establishment', () => {
    for (const e of result.employees)
      for (const id of e.pin.versionIds) expect(result.pin.versionIds).toContain(id);
    expect(result.pin.versionIds).toContain('t.pf.1');
  });

  it('replays the run byte for byte from the stored pins', () => {
    const replay = replayRun(book, run, result);
    expect(replay.identical).toBe(true);
    expect(replay.differences).toEqual([]);
  });

  it('a live replay after a salary change reports what changed', () => {
    const input = run.employees[0] as EmployeeInput;
    const stored = result.employees[0]!;
    const changed = { ...input, salary: [fixedSalary({ basic: 13000, hra: 6000, special: 4000 })] };
    const report = replayEmployee(book, changed, stored, { usePins: false });
    expect(report.identical).toBe(false);
    expect(report.differences).toEqual(
      expect.arrayContaining([
        { kind: 'line', key: 'INV-A:earning.basic', stored: '1200000', replayed: '1300000' },
      ]),
    );
    expect(report.pinChanges).toEqual([]);
  });

  it('identical run inputs give identical bytes', () => {
    expect(toJson(computeRun(frozenBook(), run))).toBe(toJson(result));
  });
});
