import { describe, expect, it } from 'vitest';
import { paymentReference, REFERENCE_MAX } from './reference';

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
    expect(() => paymentReference({ ...base, ordinal: 1, batch: 1, sequence: 10000 })).toThrow();
  });
});
