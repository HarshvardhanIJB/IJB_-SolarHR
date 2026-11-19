import { describe, expect, it } from 'vitest';
import { formatSequence, periodKey, validateTemplate } from './sequences';

describe('sequence formatting', () => {
  const base = { value: 7n, entityCode: 'DHE', yearStartMonth: 4 };

  it('renders tokens for an April–March year', () => {
    expect(formatSequence('REQ/{ENTITY}/{FY}/{SEQ:4}', { ...base, onDate: '2026-11-19' })).toBe(
      'REQ/DHE/2026-27/0007',
    );
    expect(formatSequence('{FY_SHORT}-{YYYY}-{YY}-{SEQ}', { ...base, onDate: '2027-03-31' })).toBe(
      '26-27-2027-27-7',
    );
    expect(formatSequence('{FY}/{SEQ:2}', { ...base, onDate: '2027-04-01' })).toBe('2027-28/07');
  });

  it('uses the calendar year when the year starts in January', () => {
    expect(
      formatSequence('{FY}/{SEQ:3}', { ...base, yearStartMonth: 1, onDate: '2026-02-01' }),
    ).toBe('2026/007');
  });

  it('derives the period key', () => {
    expect(periodKey('2027-03-31', 'yearly', 4)).toBe('2026');
    expect(periodKey('2027-04-01', 'yearly', 4)).toBe('2027');
    expect(periodKey('2027-04-01', 'never', 4)).toBe('all');
  });

  it('requires exactly one {SEQ} and known tokens', () => {
    expect(() => validateTemplate('EMP-{SEQ:4}')).not.toThrow();
    expect(() => validateTemplate('EMP')).toThrow();
    expect(() => validateTemplate('{SEQ}{SEQ}')).toThrow();
    expect(() => validateTemplate('{SEQ}-{MONTH}')).toThrow();
  });
});
