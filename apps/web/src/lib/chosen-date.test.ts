import { describe, expect, it } from 'vitest';
import { chosenDate } from './chosen-date';

describe('chosenDate', () => {
  it('starts with the organisation’s today, also when it arrives after the first render', () => {
    expect(chosenDate(undefined, null)).toBeNull();
    expect(chosenDate(undefined, '2026-12-18')).toBe('2026-12-18');
  });
  it('keeps what the person picked, even when today then changes', () => {
    expect(chosenDate('2026-12-01', '2026-12-18')).toBe('2026-12-01');
  });
  it('keeps a field the person cleared empty', () => {
    expect(chosenDate(null, '2026-12-18')).toBeNull();
  });
});
