import { describe, expect, it } from 'vitest';
import {
  changedPins,
  reasonsFor,
  runVariance,
  varianceFor,
  varianceTotals,
  type PersonSnapshot,
  type Thresholds,
} from './variance';

const base = (over: Partial<PersonSnapshot> = {}): PersonSnapshot => ({
  state: 'included',
  mode: 'full',
  blocked: false,
  totals: {
    gross: 100_000_00n,
    deductions: 20_000_00n,
    net: 80_000_00n,
    employerCost: 110_000_00n,
  },
  lopDays: '0',
  lines: [
    { code: 'earning.basic', section: 'earnings', amount: 100_000_00n },
    { code: 'tds', section: 'deductions', amount: 8_000_00n },
  ],
  salaryKey: 'salary-a',
  period: { from: '2027-03-01', to: '2027-03-31' },
  joiningDate: '2025-01-01',
  exitDate: null,
  pinIds: ['v1', 'v2'],
  ...over,
});
const feb = (over: Partial<PersonSnapshot> = {}) =>
  base({ period: { from: '2027-02-01', to: '2027-02-28' }, ...over });
const thresholds: Thresholds = { percentBp: 1000n, amount: 5_000_00n };

describe('variance reasons: last month was the unusual one', () => {
  it('names a part month last month for someone who joined then', () => {
    const previous = feb({ joiningDate: '2027-02-10', pinIds: ['v1', 'v2'] });
    const current = base({ pinIds: ['v1', 'v2'] });
    expect(reasonsFor(current, previous)).toEqual(['previous_joined']);
  });

  it('names loss of pay last month and this month apart', () => {
    expect(reasonsFor(base(), feb({ lopDays: '3' }))).toEqual(['previous_loss_of_pay']);
    expect(reasonsFor(base({ lopDays: '2' }), feb())).toEqual(['loss_of_pay']);
    expect(reasonsFor(base({ lopDays: '2' }), feb({ lopDays: '3' }))).toEqual([
      'loss_of_pay',
      'previous_loss_of_pay',
    ]);
    expect(reasonsFor(base({ lopDays: '2' }), feb({ lopDays: '2' }))).toEqual([]);
  });

  it('names pay that was held last month', () => {
    expect(reasonsFor(base(), feb({ state: 'held' }))).toEqual(['previous_held']);
  });

  it('keeps the rules that changed, so each can be named', () => {
    expect(changedPins(['v1', 'v3', 'v4'], ['v1', 'v2'])).toEqual(['v3', 'v4']);
    expect(changedPins(['v1'], ['v1', 'v2'])).toEqual(['v2']);
    expect(changedPins(['v1'], ['v1'])).toEqual([]);
    const v = varianceFor('p', base({ pinIds: ['v1', 'v3'] }), feb(), thresholds);
    expect(v.reasons).toContain('rule_version');
    expect(v.changedPins).toEqual(['v3']);
    expect(varianceFor('p', base(), feb(), thresholds).changedPins).toEqual([]);
  });
});

describe('variance reasons', () => {
  it('names a joiner, a leaver and a person new to the run', () => {
    expect(reasonsFor(base({ joiningDate: '2027-03-10' }), null)).toEqual(['joined']);
    expect(reasonsFor(base({ exitDate: '2027-03-20' }), feb())).toContain('left');
    expect(reasonsFor(base(), null)).toEqual(['new_in_run']);
    expect(reasonsFor(null, feb())).toEqual(['not_in_run']);
  });

  it('names loss of pay, overtime, a pay revision, an adjustment, arrears, tax and a rule version', () => {
    const current = base({
      lopDays: '2',
      salaryKey: 'salary-b',
      pinIds: ['v1', 'v3'],
      lines: [
        { code: 'earning.basic', section: 'earnings', amount: 90_000_00n },
        { code: 'oneoff.ot.overtime', section: 'earnings', amount: 1_500_00n },
        { code: 'oneoff.adj.spot_award.1', section: 'earnings', amount: 2_000_00n },
        { code: 'arrears.2027-01-01.earning.basic', section: 'arrears', amount: 3_000_00n },
        { code: 'tds', section: 'deductions', amount: 9_500_00n },
      ],
    });
    expect(reasonsFor(current, feb())).toEqual([
      'loss_of_pay',
      'overtime',
      'pay_revision',
      'adjustment',
      'arrears',
      'tax',
      'rule_version',
    ]);
  });

  it('names nothing when nothing changed', () => {
    expect(reasonsFor(base(), feb())).toEqual([]);
  });

  it('names a held person and a release', () => {
    expect(reasonsFor(base({ state: 'held' }), feb())).toContain('held');
    expect(reasonsFor(base({ mode: 'release' }), null)).toContain('released');
  });
});

describe('variance and its threshold', () => {
  it('flags a change of net over the amount, or over the percentage, from data', () => {
    const big = base({
      totals: { gross: 120_000_00n, deductions: 20_000_00n, net: 100_000_00n, employerCost: 0n },
    });
    const v = varianceFor('p1', big, feb(), thresholds);
    expect(v.net).toEqual({ previous: 80_000_00n, current: 100_000_00n, change: 20_000_00n });
    expect(v.gross.change).toBe(20_000_00n);
    expect(v.flagged).toBe(true);
    expect(v.flagReasons).toContain('threshold_amount');
    expect(v.flagReasons).toContain('threshold_percent');
    const small = base({
      totals: { gross: 100_500_00n, deductions: 20_000_00n, net: 80_500_00n, employerCost: 0n },
    });
    expect(varianceFor('p1', small, feb(), thresholds).flagged).toBe(false);
    // Only the percentage: 4,001 of 80,000 is just over five percent.
    expect(varianceFor('p1', small, feb(), { percentBp: 50n, amount: 0n }).flagReasons).toEqual([
      'threshold_percent',
    ]);
    // A threshold of zero is off.
    expect(varianceFor('p1', big, feb(), { percentBp: 0n, amount: 0n }).flagged).toBe(false);
  });

  it('flags a joiner, a leaver, a held person and a blocked result regardless of size', () => {
    expect(
      varianceFor('p', base({ joiningDate: '2027-03-10' }), feb(), { percentBp: 0n, amount: 0n })
        .flagReasons,
    ).toEqual(['joined']);
    expect(
      varianceFor('p', base({ state: 'held' }), feb(), { percentBp: 0n, amount: 0n }).flagReasons,
    ).toEqual(['held']);
    expect(
      varianceFor('p', base({ blocked: true }), feb(), { percentBp: 0n, amount: 0n }).flagReasons,
    ).toEqual(['blocked']);
  });

  it('ranks by the size of the change and totals the run', () => {
    const current = new Map([
      ['a', base({ totals: { gross: 0n, deductions: 0n, net: 82_000_00n, employerCost: 0n } })],
      ['b', base({ totals: { gross: 0n, deductions: 0n, net: 120_000_00n, employerCost: 0n } })],
    ]);
    const previous = new Map([
      ['a', feb()],
      ['b', feb()],
      ['c', feb()],
    ]);
    const list = runVariance(current, previous, thresholds);
    expect(list.map((v) => v.personId)).toEqual(['c', 'b', 'a']);
    const totals = varianceTotals(list);
    expect(totals.net.previous).toBe(240_000_00n);
    expect(totals.net.current).toBe(202_000_00n);
    expect(totals.net.change).toBe(-38_000_00n);
    expect(totals.flagged).toBeGreaterThanOrEqual(2);
  });
});

describe('variance reasons: arrears say what they are', () => {
  const arrearsLine = {
    code: 'arrears.2027-02-01.earning.basic',
    section: 'arrears',
    amount: -1_000_00n,
  };
  it('names late loss of pay, not arrears, for a period the run knows it for', () => {
    const current = base({ lines: [...base().lines, arrearsLine], lateLopPeriods: ['2027-02-01'] });
    const reasons = reasonsFor(current, feb());
    expect(reasons).toContain('late_loss_of_pay');
    expect(reasons).not.toContain('arrears');
  });

  it('keeps arrears for a correction nothing in the run explains', () => {
    const current = base({ lines: [...base().lines, arrearsLine] });
    const reasons = reasonsFor(current, feb());
    expect(reasons).toContain('arrears');
    expect(reasons).not.toContain('late_loss_of_pay');
  });
});
