/**
 * Invariants over generated INVENTED employees (frozen invented rule book): totals reconcile to
 * the paisa, net pay is never negative, output is byte-identical for identical inputs, inputs and
 * results round-trip through the bigint-safe JSON, and a pinned replay reproduces the result after
 * a newer rule version is added.
 */
import { describe, expect, it } from 'vitest';
import type { RuleVersion } from '@solarhr/rules';
import {
  computeEmployee,
  fromJson,
  replayEmployee,
  toJson,
  type EmployeeInput,
  type EmployeeResult,
} from '../index';
import { asPeriod } from './fixtures/employees';
import { FROZEN_VERSIONS, frozenBook, p } from './fixtures/frozen-book';
import { generateEmployee, prng } from './fixtures/generate';

const book = frozenBook();
const rand = prng(20261119);
const inputs: EmployeeInput[] = Array.from({ length: 300 }, (_, i) =>
  generateEmployee(rand, i, { states: ['XA', 'XB'] }),
);

// A few employees with paid history and late loss of pay (arrears, refunds, negative pay).
for (let i = 0; i < 30; i++) {
  const r = prng(1000 + i);
  const earlier = generateEmployee(r, 900 + i, { states: ['XA'], months: ['2026-07'] });
  const paid = computeEmployee(book, earlier);
  const later = generateEmployee(r, 900 + i, { states: ['XA'], months: ['2026-08'] });
  inputs.push({
    ...later,
    employeeId: earlier.employeeId,
    employment: earlier.employment.exitDate
      ? { joiningDate: earlier.employment.joiningDate }
      : earlier.employment,
    time: {
      lopDays: later.time.lopDays,
      lateLop: [{ periodFrom: '2026-07-01', days: String(1 + (i % 12)) }],
    },
    history: [{ input: asPeriod(earlier), result: paid }],
  });
}

const results = inputs.map((input) => computeEmployee(book, input));

function sumBy(r: EmployeeResult, effect: 'earning' | 'deduction' | 'employer'): bigint {
  return r.lines.filter((l) => l.effect === effect).reduce((s, l) => s + l.amount, 0n);
}

describe('invariants over generated employees', () => {
  it('every generated employee computes without blocking issues', () => {
    const blocked = results
      .map((r, i) => ({
        id: inputs[i]?.employeeId,
        issues: r.issues.filter((x) => x.severity === 'blocking'),
      }))
      .filter((x) => x.issues.length > 0);
    expect(blocked).toEqual([]);
  });

  it('net = gross − deductions to the paisa, and totals equal the sum of lines', () => {
    for (const r of results) {
      expect(r.totals.gross).toBe(sumBy(r, 'earning'));
      expect(r.totals.deductions).toBe(sumBy(r, 'deduction'));
      expect(r.totals.employerContributions).toBe(sumBy(r, 'employer'));
      expect(r.totals.net).toBe(r.totals.gross - r.totals.deductions);
      expect(r.totals.employerCost).toBe(r.totals.gross + r.totals.employerContributions);
    }
  });

  it('net pay is never negative; every limited deduction is carried forward', () => {
    for (const r of results) {
      expect(r.totals.net >= 0n).toBe(true);
      const limited = r.lines
        .filter((l) => l.requested !== undefined)
        .reduce((s, l) => s + ((l.requested ?? 0n) - l.amount), 0n);
      const carried = r.carryForwards
        .filter((c) => c.reason !== 'NEGATIVE_NET')
        .reduce((s, c) => s + c.amount, 0n);
      expect(carried).toBe(limited);
    }
  });

  it('the generator reaches the interesting paths', () => {
    const all = results.flatMap((r) => r.issues.map((i) => i.code));
    for (const code of ['CARRIED_FORWARD', 'PT_ANNUAL_CAP_REACHED', 'NEGATIVE_NET'])
      expect(all).toContain(code);
    expect(results.some((r) => r.lines.some((l) => l.section === 'arrears'))).toBe(true);
    expect(results.some((r) => (r.facts.pf?.segments ?? 1) > 1)).toBe(true);
    expect(results.some((r) => r.lines.some((l) => l.code === 'tds'))).toBe(true);
  });

  it('identical inputs give byte-identical output (fresh book, fresh run)', () => {
    const again = frozenBook();
    for (const [i, input] of inputs.entries()) {
      expect(toJson(computeEmployee(again, input))).toBe(toJson(results[i]));
    }
  });

  it('inputs and results round-trip through the bigint-safe JSON', () => {
    for (const [i, input] of inputs.slice(0, 60).entries()) {
      const decoded = fromJson<EmployeeInput>(toJson(input));
      expect(decoded).toEqual(input);
      expect(toJson(computeEmployee(book, decoded))).toBe(toJson(results[i]));
      expect(fromJson<EmployeeResult>(toJson(results[i]))).toEqual(results[i]);
    }
  });

  // 330 employees replayed twice (pinned and live) = 660 full computations: ~1.3 s alone, but it
  // exceeded the 5 s default once in ten full-suite runs under parallel load. The work is CPU-bound
  // and deterministic, so an explicit 30 s budget removes the flake without dropping any case.
  const REPLAY_TIMEOUT_MS = 30_000;
  it(
    'replay with the stored pin reproduces the result after a newer rule version is added',
    () => {
      // A later, more specific PF version for state XA (invented ceiling ₹18,000) changes live
      // resolution for every XA period from 1 Apr 2026, but not a pinned replay.
      const newer: RuleVersion = {
        ...(FROZEN_VERSIONS.find((v) => v.id === 't.pf.1') as RuleVersion),
        id: 't.pf.XA.correction',
        scope: { country: 'IN', state: 'XA' },
        effectiveFrom: '2026-04-01',
        values: {
          ...(FROZEN_VERSIONS.find((v) => v.id === 't.pf.1') as RuleVersion).values,
          wage_ceiling: { kind: 'money', paise: p('18000') },
          edli_wage_ceiling: { kind: 'money', paise: p('18000') },
        },
      };
      delete (newer as { effectiveTo?: string }).effectiveTo;
      const updated = frozenBook([newer]);
      let changedLive = 0;
      for (const [i, input] of inputs.entries()) {
        const stored = results[i] as EmployeeResult;
        const replay = replayEmployee(updated, input, stored);
        expect(replay.identical).toBe(true);
        expect(replay.differences).toEqual([]);
        const live = replayEmployee(updated, input, stored, { usePins: false });
        if (!live.identical) changedLive += 1;
      }
      expect(changedLive).toBeGreaterThan(0);
    },
    REPLAY_TIMEOUT_MS,
  );
});
