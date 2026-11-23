import { describe, expect, it } from 'vitest';
import { sumRun, type TotalsRow } from './totals';

const result = (
  gross: bigint,
  deductions: bigint,
  employer: bigint,
  status: 'ok' | 'blocked' = 'ok',
) => ({
  status,
  totals: {
    gross,
    deductions,
    net: gross - deductions,
    employerContributions: employer,
    employerCost: gross + employer,
  },
});

describe('run totals', () => {
  it('are the sum of the people to the paisa', () => {
    const rows: TotalsRow[] = [
      { state: 'included', mode: 'full', result: result(5_000_001n, 600_333n, 120_017n) },
      { state: 'included', mode: 'full', result: result(4_999_999n, 450_001n, 99_999n) },
      { state: 'included', mode: 'full', result: result(1n, 0n, 0n) },
    ];
    const t = sumRun(rows);
    expect(t.gross).toBe(5_000_001n + 4_999_999n + 1n);
    expect(t.deductions).toBe(600_333n + 450_001n);
    expect(t.net).toBe(t.gross - t.deductions);
    expect(t.employerCost).toBe(t.gross + t.employerContributions);
    expect(t.payNet).toBe(t.net);
    expect(t.people).toBe(3);
  });

  it('leaves out excluded people, counts blocked ones and keeps held pay out of the payment', () => {
    const t = sumRun([
      { state: 'included', mode: 'full', result: result(1_000_000n, 100_000n, 10_000n) },
      { state: 'excluded', mode: 'full', result: null },
      { state: 'held', mode: 'full', result: result(2_000_000n, 200_000n, 20_000n) },
      { state: 'included', mode: 'full', result: result(0n, 0n, 0n, 'blocked') },
    ]);
    expect(t).toMatchObject({ people: 3, excluded: 1, held: 1, blocked: 1 });
    expect(t.net).toBe(900_000n + 1_800_000n);
    expect(t.heldNet).toBe(1_800_000n);
    expect(t.payNet).toBe(900_000n);
  });

  it('pays a released hold in the run that releases it, calculated once', () => {
    const t = sumRun([
      { state: 'included', mode: 'release', result: null, releasedNet: 1_800_000n },
      {
        state: 'included',
        mode: 'full',
        result: result(1_000_000n, 100_000n, 0n),
        releasedNet: 700_000n,
      },
    ]);
    expect(t.people).toBe(1);
    expect(t.net).toBe(900_000n);
    expect(t.released).toBe(2);
    expect(t.releasedNet).toBe(2_500_000n);
    expect(t.payNet).toBe(900_000n + 2_500_000n);
  });
});
