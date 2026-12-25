import { describe, expect, it } from 'vitest';
import type { DeclarationData } from './data';
import { declaredTaxOf, itemsOf, previousBasis } from './items';
import { itemStatusOf, monthOfTaxYear, proofsOnlyOn, regimeLocked, rentItemKey } from './pure';
import { taxYearRulesOn } from './pack';
import { RulesError, type RuleBook, type RulesErrorCode } from '@solarhr/rules';

const data: DeclarationData = {
  claims: { investments: '15000000', health_self: '2500000', donations: '0' },
  rent: [{ from: '2026-04-01', to: '2027-03-31', city: 'mumbai', monthlyRent: '3000000' }],
  homeLoanInterest: '20000000',
  previousEmployer: {
    name: 'Demo Earlier Employer',
    income: '40000000',
    taxDeducted: '2000000',
    exemptions: '100000',
    professionalTax: '20000',
  },
  parentsSenior: false,
};
const RENT = rentItemKey(data.rent[0]!);

describe('the proof month', () => {
  it('counts verified amounts from the cut-off month of the tax year, across the new year', () => {
    expect(proofsOnlyOn('2026-04-01', '2026-12-31', 1)).toBe(false);
    expect(proofsOnlyOn('2026-04-01', '2027-01-01', 1)).toBe(true);
    expect(proofsOnlyOn('2026-04-01', '2027-03-31', 1)).toBe(true);
    expect(proofsOnlyOn('2026-04-01', '2026-09-30', 9)).toBe(true);
    expect(proofsOnlyOn('2026-04-01', '2026-08-31', 9)).toBe(false);
    expect(proofsOnlyOn('2026-04-01', '2027-03-31', undefined)).toBe(false);
  });
  it('numbers the months of the year from its first', () => {
    expect(monthOfTaxYear('2026-04-01', '2026-03-31')).toBe(0);
    expect(monthOfTaxYear('2026-04-01', '2026-04-01')).toBe(1);
    expect(monthOfTaxYear('2026-04-01', '2027-03-01')).toBe(12);
  });
});

describe('the regime lock', () => {
  const locked = (over: Partial<Parameters<typeof regimeLocked>[0]>) =>
    regimeLocked({
      monthOfYear: 3,
      changeUntilMonth: 0,
      hasChoice: true,
      taxDeducted: false,
      reopened: false,
      ...over,
    });
  it('holds a choice once the pack’s month has passed', () => {
    expect(locked({})).toBe(true);
    expect(locked({ monthOfYear: 0 })).toBe(false);
    expect(locked({ changeUntilMonth: 3 })).toBe(false);
    expect(locked({ changeUntilMonth: 2 })).toBe(true);
  });
  it('lets a first choice be made until tax has been computed, and payroll can reopen', () => {
    expect(locked({ hasChoice: false })).toBe(false);
    expect(locked({ hasChoice: false, taxDeducted: true })).toBe(true);
    expect(locked({ reopened: true, taxDeducted: true })).toBe(false);
  });
});

describe('what the engine is given', () => {
  type Given = Parameters<typeof declaredTaxOf>[0]['decisions'];
  const nothing: Given = new Map();
  const decisions: Given = new Map<
    string,
    { outcome: 'accepted' | 'rejected'; amount: bigint | null }
  >([
    ['investments', { outcome: 'accepted', amount: 20_000_000n }],
    ['health_self', { outcome: 'rejected', amount: null }],
    [RENT, { outcome: 'accepted', amount: 2_000_000n }],
  ]);
  const given = (proofsOnly: boolean, map: Given) =>
    declaredTaxOf({ regime: 'old', data, decisions: map, proofsOnly, regimeReopened: false });

  it('before the cut-off keeps the declared figures and records what was accepted', () => {
    const d = given(false, decisions);
    expect(d.claims).toEqual({
      // Accepted never exceeds what is declared now.
      investments: { declared: 15_000_000n, verified: 15_000_000n },
      health_self: { declared: 2_500_000n, verified: 0n },
    });
    expect(d.rent[0]).toMatchObject({ monthlyRent: 3_000_000n, verified: true });
    expect(d.previousEmployers[0]).toEqual({
      grossSalary: 40_000_000n,
      exemptions: 100_000n,
      professionalTax: 20_000n,
      tds: 2_000_000n,
    });
    expect(d.selfOccupiedInterest).toEqual({ declared: 20_000_000n });
  });

  it('from the cut-off counts only what was accepted, and keeps the earlier salary', () => {
    const d = given(true, decisions);
    expect(d.rent[0]).toMatchObject({ monthlyRent: 2_000_000n, verified: true });
    expect(d.previousEmployers[0]).toEqual({
      grossSalary: 40_000_000n,
      exemptions: 0n,
      professionalTax: 0n,
      tds: 0n,
    });
    expect(given(true, nothing).rent[0]).toMatchObject({ verified: false });
    expect(given(true, nothing).claims['investments']).toEqual({ declared: 15_000_000n });
  });

  const previousAccepted = (basis: string, exemptions: bigint, professionalTax: bigint) =>
    new Map([
      [
        'previous_employer',
        {
          outcome: 'accepted' as const,
          amount: 2_000_000n,
          basis,
          exemptions,
          professionalTax,
        },
      ],
    ]);

  it('counts each of an earlier employer’s figures up to what was accepted of it', () => {
    const part = previousAccepted(previousBasis(data)!, 40_000n, 900_000n);
    expect(given(true, part).previousEmployers[0]).toMatchObject({
      exemptions: 40_000n,
      // Accepted never exceeds what is declared now.
      professionalTax: 20_000n,
    });
    expect(given(false, part).previousEmployers[0]).toMatchObject({ exemptions: 100_000n });
  });

  it('drops an earlier employer’s acceptance when any of their figures changes', () => {
    const accepted = (basis: string) => previousAccepted(basis, 100_000n, 20_000n);
    const after = (basis: string) => given(true, accepted(basis)).previousEmployers[0]!;
    expect(after(previousBasis(data)!)).toMatchObject({ tds: 2_000_000n, exemptions: 100_000n });
    // Accepted on other figures: nothing of theirs counts but the salary.
    expect(after('40000000:2000000:0:20000')).toMatchObject({
      tds: 0n,
      exemptions: 0n,
      grossSalary: 40_000_000n,
    });
  });

  it('asks proof for each amount declared, rent by the line', () => {
    expect(itemsOf(data).map((i) => [i.key, i.declared])).toEqual([
      ['health_self', 2_500_000n],
      ['investments', 15_000_000n],
      ['self_occupied_interest', 20_000_000n],
      [RENT, 3_000_000n],
      ['previous_employer', 2_000_000n],
    ]);
  });

  it('a proof the last decision did not see waits to be looked at', () => {
    expect(itemStatusOf([], null)).toBe('no_proof');
    expect(itemStatusOf(['a'], null)).toBe('pending');
    expect(itemStatusOf(['a'], { outcome: 'rejected', proofIds: ['a'] })).toBe('rejected');
    expect(itemStatusOf(['a', 'b'], { outcome: 'rejected', proofIds: ['a'] })).toBe('pending');
    expect(itemStatusOf(['a'], { outcome: 'accepted', proofIds: ['a'] })).toBe('accepted');
  });
});

describe('a pack that cannot be read', () => {
  const failing = (code: RulesErrorCode) =>
    ({
      resolve: () => {
        throw new RulesError(code, 'an invented failure');
      },
    }) as unknown as RuleBook;

  it('is no tax year only when no version covers the date; anything else is thrown', () => {
    expect(taxYearRulesOn(failing('NO_RULE'), '2026-05-01')).toBeNull();
    expect(() => taxYearRulesOn(failing('UNKNOWN_FIELD'), '2026-05-01')).toThrow(
      'an invented failure',
    );
    // A version without a field the declaration needs.
    const incomplete = {
      resolve: () => ({
        date: () => {
          throw new RulesError('UNKNOWN_FIELD', 'no tax_year_start');
        },
      }),
    } as unknown as RuleBook;
    expect(() => taxYearRulesOn(incomplete, '2026-05-01')).toThrow('no tax_year_start');
  });
});
