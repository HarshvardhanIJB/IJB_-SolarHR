import { describe, expect, it } from 'vitest';
import { encashableLeave } from './encashable';

describe('leave a settlement pays for', () => {
  it('never pays comp off to someone exempt from overtime, even when the policy lists it', () => {
    const compOff = { listed: true, category: 'comp_off' };
    expect(encashableLeave({ ...compOff, overtimeClass: 'exempt' })).toBe(false);
    expect(encashableLeave({ ...compOff, overtimeClass: 'eligible' })).toBe(true);
    expect(encashableLeave({ ...compOff, overtimeClass: null })).toBe(true);
  });

  it('pays other leave as the policy lists it, whatever the class', () => {
    const earned = { category: 'earned', overtimeClass: 'exempt' as const };
    expect(encashableLeave({ ...earned, listed: true })).toBe(true);
    expect(encashableLeave({ ...earned, listed: false })).toBe(false);
  });
});
