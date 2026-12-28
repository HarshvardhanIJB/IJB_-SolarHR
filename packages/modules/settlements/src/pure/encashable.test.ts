import { describe, expect, it } from 'vitest';
import { exemptCompOff, settlementLeave } from './encashable';

const balance = (code: string, category: string, balanceMilli: number, exemptMilli = 0) => ({
  code,
  name: code,
  category,
  balanceMilli,
  exemptMilli,
});
const listed = new Set(['CO', 'EL']);
const read = (result: ReturnType<typeof settlementLeave>) =>
  result.lines.map((l) => [l.code, l.encashable, l.payableMilli]);

describe('leave a settlement pays for', () => {
  it('never pays comp off earned while exempt, even when the policy lists it, and says so', () => {
    const result = settlementLeave({
      balances: [balance('CO', 'comp_off', 2000, 2000), balance('EL', 'earned', 6000)],
      listed,
    });
    expect(read(result)).toEqual([
      ['CO', false, 0],
      ['EL', true, null],
    ]);
    expect(result.warnings).toEqual(['COMP_OFF_EXEMPT_NOT_PAID']);
  });

  it('pays the days earned before becoming exempt and keeps back the rest', () => {
    const result = settlementLeave({
      balances: [balance('CO', 'comp_off', 3000, 1000)],
      listed,
    });
    expect(read(result)).toEqual([['CO', true, 2000]]);
    expect(result.warnings).toEqual(['COMP_OFF_EXEMPT_NOT_PAID']);
  });

  it('follows the policy where nothing was earned while exempt, with no warning', () => {
    const result = settlementLeave({
      balances: [balance('CO', 'comp_off', 2000), balance('SL', 'sick', 4000)],
      listed,
    });
    expect(read(result)).toEqual([
      ['CO', true, null],
      ['SL', false, null],
    ]);
    expect(result.warnings).toEqual([]);
  });

  it('says nothing where no day is taken away', () => {
    for (const input of [
      { balances: [balance('CO', 'comp_off', 0, 1000)], listed },
      { balances: [balance('CO', 'comp_off', 2000, 2000)], listed: new Set(['EL']) },
    ])
      expect(settlementLeave(input).warnings).toEqual([]);
  });
});

describe('comp off earned while exempt', () => {
  const credits = [
    { earnedOn: '2026-05-03', remainingMilli: 1000 },
    { earnedOn: '2026-09-06', remainingMilli: 500 },
  ];

  it('goes by the day each credit was earned, not by the class on leaving', () => {
    // Eligible by the time they leave: the day earned while exempt stays unpaid.
    expect(
      exemptCompOff({
        balanceMilli: 1500,
        credits,
        exemptOn: new Set(['2026-05-03']),
        exemptAtExit: false,
      }),
    ).toBe(1000);
    // Exempt by the time they leave: the days earned before are still theirs.
    expect(
      exemptCompOff({ balanceMilli: 1500, credits, exemptOn: new Set(), exemptAtExit: true }),
    ).toBe(0);
  });

  it('goes by the class on leaving for days with no day of their own', () => {
    const input = { balanceMilli: 3000, credits, exemptOn: new Set<string>() };
    expect(exemptCompOff({ ...input, exemptAtExit: true })).toBe(1500);
    expect(exemptCompOff({ ...input, exemptAtExit: false })).toBe(0);
  });
});
