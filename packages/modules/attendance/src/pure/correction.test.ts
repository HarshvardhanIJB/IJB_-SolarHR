import { describe, expect, it } from 'vitest';
import { lastCorrectionDay, type CorrectionRule } from './correction';

// Wednesday 14 October 2026; weekends are not working days.
const workDate = '2026-10-14';
const isWorkingDay = (date: string) => ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
const last = (rule: CorrectionRule, cutOffDate: string | null = null) =>
  lastCorrectionDay({ workDate, rule, isWorkingDay, cutOffDate });

describe('the correction window', () => {
  it('counts calendar days', () => {
    expect(last({ days: 3, unit: 'calendar', untilCutOff: false })).toBe('2026-10-17');
  });

  it('counts working days, passing over days off', () => {
    // Thursday, Friday, then Monday.
    expect(last({ days: 3, unit: 'working', untilCutOff: false })).toBe('2026-10-19');
  });

  it('never goes past the period’s cut-off when the policy says so', () => {
    const rule: CorrectionRule = { days: 3, unit: 'working', untilCutOff: true };
    expect(last(rule, '2026-10-16')).toBe('2026-10-16');
    expect(last(rule, '2026-10-30')).toBe('2026-10-19');
    expect(last(rule, null)).toBe('2026-10-19');
    expect(last({ ...rule, untilCutOff: false }, '2026-10-16')).toBe('2026-10-19');
  });
});
