import { describe, expect, it } from 'vitest';
import { pickLayout } from './document-layouts';
import { byPerson, leaveFigures } from './leave-source';

const entry = (kind: string, milliDays: number, effectiveOn: string, sourceType = kind) => ({
  kind,
  sourceType,
  milliDays,
  effectiveOn,
});

describe('a month’s leave figures', () => {
  it('splits the ledger into opening, added, taken, lapsed and closing', () => {
    const figures = leaveFigures(
      'EL',
      [
        entry('opening', 10_000, '2026-04-01'),
        entry('debit', -2_000, '2026-09-10', 'request'),
        entry('credit', 1_500, '2026-10-01', 'accrual'),
        entry('debit', -2_000, '2026-10-12', 'request'),
        // Cancelled again: given back, so not counted as taken.
        entry('adjustment', 1_000, '2026-10-14', 'request_release'),
        entry('expiry', -500, '2026-10-20'),
        entry('adjustment', -1_000, '2026-10-21'),
        entry('debit', -500, '2026-11-02', 'request'),
      ],
      '2026-10-01',
      '2026-10-31',
    );
    expect(figures).toEqual({
      code: 'EL',
      opening: 8_000,
      credited: 1_500,
      taken: 1_000,
      lapsed: 500,
      encashed: 0,
      adjusted: -1_000,
      closing: 7_000,
    });
    const { opening, credited, taken, lapsed, encashed, adjusted, closing } = figures;
    expect(opening + credited - taken - lapsed - encashed + adjusted).toBe(closing);
  });

  it('takes the leave module’s rows as they are, by person', () => {
    const row = {
      personId: 'p1',
      typeCode: 'EL',
      openingMilli: 12_000,
      creditedMilli: 1_500,
      takenMilli: 1_000,
      lapsedMilli: 0,
      encashedMilli: 2_000,
      adjustedMilli: -500,
      closingMilli: 10_000,
    };
    expect(byPerson([row, { ...row, typeCode: 'CL' }]).get('p1')).toMatchObject([
      { code: 'EL', opening: 12_000, taken: 1_000, encashed: 2_000, adjusted: -500 },
      { code: 'CL', closing: 10_000 },
    ]);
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
