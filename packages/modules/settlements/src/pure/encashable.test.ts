import { describe, expect, it } from 'vitest';
import { settlementLeave } from './encashable';

const balance = (code: string, category: string, balanceMilli: number) => ({
  code,
  name: code,
  category,
  balanceMilli,
});
const compOff = balance('CO', 'comp_off', 2000);
const earned = balance('EL', 'earned', 6000);
const listed = new Set(['CO', 'EL']);

describe('leave a settlement pays for', () => {
  it('never pays comp off to someone exempt, even when the policy lists it, and says so', () => {
    const result = settlementLeave({
      balances: [compOff, earned],
      listed,
      overtimeClass: 'exempt',
    });
    expect(result.lines.map((l) => [l.code, l.encashable])).toEqual([
      ['CO', false],
      ['EL', true],
    ]);
    expect(result.warnings).toEqual(['COMP_OFF_EXEMPT_NOT_PAID']);
  });

  it('follows the policy for the eligible and the unclassed, with no warning', () => {
    for (const overtimeClass of ['eligible', null] as const) {
      const result = settlementLeave({ balances: [compOff], listed, overtimeClass });
      expect(result.lines[0]!.encashable).toBe(true);
      expect(result.warnings).toEqual([]);
    }
  });

  it('says nothing where no day is taken away', () => {
    const none = { ...compOff, balanceMilli: 0 };
    for (const input of [
      { balances: [none], listed },
      { balances: [compOff], listed: new Set(['EL']) },
    ])
      expect(settlementLeave({ ...input, overtimeClass: 'exempt' }).warnings).toEqual([]);
  });
});
