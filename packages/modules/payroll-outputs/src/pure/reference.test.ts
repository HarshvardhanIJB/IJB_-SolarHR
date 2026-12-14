import { describe, expect, it } from 'vitest';
import { DEMO_DELIMITED_LAYOUT, DEMO_FIXED_LAYOUT } from '../demo-layouts';
import {
  paymentReference,
  REFERENCE_MAX,
  REFERENCE_ORDINAL_AT,
  REFERENCE_ROWS_MAX,
} from './reference';

const base = { periodFrom: '2026-08-01', kind: 'regular', sequence: 1 } as const;

describe('payment reference', () => {
  it('has fixed widths and fits the narrowest layout', () => {
    const ref = paymentReference({ ...base, ordinal: 1, batch: 1 });
    expect(ref).toBe('P2608R0101-0001');
    expect(ref).toHaveLength(15);
  });
  it('reads differently for (run 1, batch 12) and (run 11, batch 2)', () => {
    const a = paymentReference({ ...base, ordinal: 1, batch: 12 });
    const b = paymentReference({ ...base, ordinal: 11, batch: 2 });
    expect(a).toBe('P2608R0112-0001');
    expect(b).toBe('P2608R1102-0001');
    expect(a).not.toBe(b);
  });
  it('never repeats over every run, batch and row it can name', () => {
    const seen = new Set<string>();
    for (const kind of ['regular', 'supplementary', 'off_cycle'] as const)
      for (const ordinal of [1, 2, 9, 10, 11, 99])
        for (const batch of [1, 2, 9, 10, 11, 12, 99])
          for (const sequence of [1, 9999]) {
            const ref = paymentReference({
              periodFrom: '2026-09-01',
              kind,
              ordinal,
              batch,
              sequence,
            });
            expect(seen.has(ref)).toBe(false);
            seen.add(ref);
          }
  });
  it('refuses a part that does not fit its width', () => {
    expect(() => paymentReference({ ...base, ordinal: REFERENCE_MAX + 1, batch: 1 })).toThrow();
    expect(() => paymentReference({ ...base, ordinal: 1, batch: 0 })).toThrow();
    expect(() =>
      paymentReference({ ...base, ordinal: 1, batch: 1, sequence: REFERENCE_ROWS_MAX + 1 }),
    ).toThrow();
  });
  it('fits the reference column of both demo layouts at its widest', () => {
    const widest = paymentReference({
      ...base,
      kind: 'supplementary',
      ordinal: REFERENCE_MAX,
      batch: REFERENCE_MAX,
      sequence: REFERENCE_ROWS_MAX,
    });
    expect(widest).toBe('P2608S9999-9999');
    const limits = [DEMO_DELIMITED_LAYOUT, DEMO_FIXED_LAYOUT].map((layout) => {
      const column = layout.detail.find((c) => c.field === 'reference')!;
      return column.maxLength ?? column.width!;
    });
    expect(limits).toEqual([20, 16]);
    for (const limit of limits) expect(widest.length).toBeLessThanOrEqual(limit);
  });
  it('keeps the run ordinal where the database reads it back (1-based substring)', () => {
    const { start, length } = REFERENCE_ORDINAL_AT;
    for (const ordinal of [1, 7, 10, 42, REFERENCE_MAX]) {
      const ref = paymentReference({ ...base, ordinal, batch: 3, sequence: 12 });
      expect(Number(ref.substring(start - 1, start - 1 + length))).toBe(ordinal);
    }
  });
});
