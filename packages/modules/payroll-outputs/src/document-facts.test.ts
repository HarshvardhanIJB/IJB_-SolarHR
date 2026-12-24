import { describe, expect, it } from 'vitest';
import { leaveFigures } from './document-facts';
import { pickLayout } from './document-layouts';

const entry = (kind: string, milliDays: number, effectiveOn: string, released = false) => ({
  kind,
  milliDays,
  effectiveOn,
  released,
});

describe('a month’s leave figures', () => {
  it('splits the ledger into opening, added, taken and closing', () => {
    const figures = leaveFigures(
      'EL',
      [
        entry('opening', 10_000, '2026-04-01'),
        entry('debit', -2_000, '2026-09-10'),
        entry('credit', 1_500, '2026-10-01'),
        entry('debit', -2_000, '2026-10-12'),
        // Cancelled again: given back, so not counted as taken.
        entry('adjustment', 1_000, '2026-10-14', true),
        entry('debit', -500, '2026-11-02'),
      ],
      '2026-10-01',
      '2026-10-31',
    );
    expect(figures).toEqual({
      code: 'EL',
      opening: 8_000,
      credited: 1_500,
      consumed: 1_000,
      closing: 8_500,
    });
    expect(figures.opening + figures.credited - figures.consumed).toBe(figures.closing);
  });
});

describe('which layout applies', () => {
  const version = (id: string, legalEntityId: string | null, effectiveFrom: string) => ({
    id,
    legalEntityId,
    effectiveFrom,
    decidedAt: new Date('2026-09-01T00:00:00Z'),
  });
  const rows = [
    version('all-april', null, '2026-04-01'),
    version('all-october', null, '2026-10-01'),
    version('one-june', 'one', '2026-06-01'),
  ];

  it('is the entity’s own before the company-wide one, the latest date that has come', () => {
    expect(pickLayout(rows, 'one', '2026-10-31')?.id).toBe('one-june');
    expect(pickLayout(rows, 'two', '2026-10-31')?.id).toBe('all-october');
    expect(pickLayout(rows, 'two', '2026-09-30')?.id).toBe('all-april');
    expect(pickLayout(rows, 'one', '2026-05-31')?.id).toBe('all-april');
    expect(pickLayout(rows, 'one', '2026-03-31')).toBeNull();
  });
});
