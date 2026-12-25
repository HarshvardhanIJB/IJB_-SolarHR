import { describe, expect, it } from 'vitest';
import { periodStatement, type StatementEntry } from './period';

describe('a period statement', () => {
  const entries: StatementEntry[] = [
    { date: '2030-02-01', milli: 10_000, column: 'credited' },
    { date: '2030-02-10', milli: -2000, column: 'taken' },
    { date: '2030-03-01', milli: 1500, column: 'credited' },
    { date: '2030-03-31', milli: -1000, column: 'taken' },
    { date: '2030-03-31', milli: -500, column: 'lapsed' },
    { date: '2030-03-20', milli: -3000, column: 'encashed' },
    { date: '2030-03-05', milli: 500, column: 'adjusted' },
    { date: '2030-04-01', milli: -1000, column: 'taken' },
  ];
  it('opens with what came before and closes with what the period left', () => {
    expect(periodStatement(entries, '2030-03-01', '2030-03-31')).toEqual({
      openingMilli: 8000,
      creditedMilli: 1500,
      takenMilli: 1000,
      lapsedMilli: 500,
      encashedMilli: 3000,
      adjustedMilli: 500,
      closingMilli: 5500,
    });
  });
  it('opens and closes alike when all the movement came before', () => {
    expect(periodStatement(entries, '2030-06-01', '2030-06-30')).toMatchObject({
      openingMilli: 4500,
      closingMilli: 4500,
      creditedMilli: 0,
    });
  });
  it('reads zero, not minus zero, where nothing moved', () => {
    expect(periodStatement([], '2030-03-01', '2030-03-31').takenMilli).toBe(0);
  });
});
