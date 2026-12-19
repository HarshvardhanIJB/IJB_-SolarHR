import { describe, expect, it } from 'vitest';
import {
  ageBucket,
  ageingGrid,
  blocking,
  countLines,
  claimVoucherBody,
  dayFirst,
  evaluateBill,
  inr,
  needsException,
  parseRupees,
  plainRupees,
  referenceQr,
  refuseActor,
  splitTaxable,
  tallyFile,
  thresholdFacts,
  type BillCheckInput,
  type LinePolicy,
  type VoucherData,
} from './index';

const policy: LinePolicy = {
  allowed: true,
  perBill: 150_000n,
  perDay: 300_000n,
  perMonth: 2_000_000n,
  overLimitAction: 'exception',
  fileRequiredOver: 20_000n,
  originalsRequired: false,
  taxable: false,
  versionIds: ['v1'],
};
const base: BillCheckInput = {
  amount: 100_000n,
  billDate: '2026-08-20',
  today: '2026-08-26',
  emergency: false,
  hasFile: true,
  policy,
  window: { days: 60, action: 'exception' },
  sameDayOthers: 0n,
  sameMonthOthers: 0n,
};

describe('limits', () => {
  it('has no flags inside every limit', () => {
    expect(evaluateBill(base)).toEqual([]);
  });
  it('flags a bill over its per-bill limit with the limit and the excess', () => {
    const flags = evaluateBill({ ...base, amount: 145_000n + 20_000n });
    expect(flags).toEqual([
      { code: 'over_bill_limit', action: 'exception', limitPaise: '150000', overPaise: '15000' },
    ]);
    expect(needsException(flags)).toBe(true);
    expect(blocking(flags)).toEqual([]);
  });
  it('counts the day and the month with what was claimed before', () => {
    const flags = evaluateBill({ ...base, sameDayOthers: 250_000n, sameMonthOthers: 1_950_000n });
    expect(flags.map((f) => f.code)).toEqual(['over_day_limit', 'over_month_limit']);
    expect(flags[0]).toMatchObject({ overPaise: '50000' });
    expect(flags[1]).toMatchObject({ overPaise: '50000' });
  });
  it('treats a limit of 0 as no limit', () => {
    expect(
      evaluateBill({
        ...base,
        amount: 99_999_900n,
        policy: { ...policy, perBill: 0n, perDay: 0n, perMonth: 0n },
      }),
    ).toEqual([]);
  });
  it('blocks when policy says block, and when the category is not allowed or has no policy', () => {
    const blocked = evaluateBill({
      ...base,
      amount: 200_000n,
      policy: { ...policy, overLimitAction: 'block' },
    });
    expect(blocking(blocked)).toHaveLength(1);
    expect(blocking(evaluateBill({ ...base, policy: { ...policy, allowed: false } }))).toEqual([
      { code: 'not_allowed', action: 'block' },
    ]);
    expect(blocking(evaluateBill({ ...base, policy: null }))[0]?.code).toBe('not_allowed');
  });
  it('asks for a file from the amount policy gives, and only informs for an emergency', () => {
    expect(evaluateBill({ ...base, hasFile: false })).toEqual([
      { code: 'file_missing', action: 'block' },
    ]);
    expect(evaluateBill({ ...base, hasFile: false, emergency: true })).toEqual([
      { code: 'file_missing', action: 'info' },
    ]);
    expect(evaluateBill({ ...base, hasFile: false, amount: 19_999n })).toEqual([]);
  });
  it('applies the claim window from the bill date, by calendar days', () => {
    expect(evaluateBill({ ...base, billDate: '2026-06-27' })).toEqual([]);
    expect(evaluateBill({ ...base, billDate: '2026-06-26' })).toEqual([
      { code: 'outside_window', action: 'exception', limitPaise: '60' },
    ]);
  });
  it('adds approvers from the amount and the policy thresholds', () => {
    const t = { financeAbove: 500_000n, directorAbove: 10_000_000n };
    expect(thresholdFacts(499_999n, t)).toEqual({ needsFinance: false, needsDirector: false });
    expect(thresholdFacts(500_000n, t)).toEqual({ needsFinance: true, needsDirector: false });
    expect(thresholdFacts(10_000_000n, t)).toEqual({ needsFinance: true, needsDirector: true });
    expect(thresholdFacts(1n, { financeAbove: 0n, directorAbove: 0n })).toEqual({
      needsFinance: false,
      needsDirector: false,
    });
  });
  it('splits the taxable and the non-taxable part exactly', () => {
    expect(
      splitTaxable([
        { amount: 100_001n, taxable: true },
        { amount: 250_050n, taxable: false },
        { amount: 3n, taxable: true },
      ]),
    ).toEqual({ taxable: 100_004n, nonTaxable: 250_050n });
  });
});

describe('counting lines', () => {
  it('counts a line over a limit apart from one that only needs its file, each line once', () => {
    const meals = evaluateBill({ ...base, amount: 165_000n });
    const cab = evaluateBill({ ...base, hasFile: false });
    const both = evaluateBill({ ...base, amount: 165_000n, hasFile: false });
    expect(meals.map((f) => f.code)).toEqual(['over_bill_limit']);
    expect(cab.map((f) => f.code)).toEqual(['file_missing']);
    expect(countLines([meals, cab, [], both])).toEqual({
      overLimit: 2,
      needingFile: 2,
      blocked: 2,
      exception: 2,
    });
    // The window is a rule on the date, not a limit on the amount.
    expect(countLines([evaluateBill({ ...base, billDate: '2026-06-01' })])).toMatchObject({
      overLimit: 0,
      exception: 1,
    });
    expect(countLines([])).toEqual({ overLimit: 0, needingFile: 0, blocked: 0, exception: 0 });
  });
});

describe('who may take the next step', () => {
  const claim = { claimantUserId: 'c', verifierId: 'v', approverId: 'a', kind: 'regular' as const };
  it('refuses the claimant at every step', () => {
    for (const step of ['verify', 'approve', 'pay'] as const) {
      expect(refuseActor(step, 'c', claim)).toBe(`errors.expenses.own.${step}`);
    }
  });
  it('refuses the verifier as approver and the approver as payer', () => {
    expect(refuseActor('approve', 'v', claim)).toBe('errors.expenses.verifierApproves');
    expect(refuseActor('pay', 'a', claim)).toBe('errors.expenses.approverPays');
    expect(refuseActor('pay', 'v', claim)).toBeNull();
    expect(refuseActor('approve', 'v', { ...claim, kind: 'emergency' })).toBeNull();
  });
});

describe('ageing', () => {
  it('buckets by whole days', () => {
    expect([0, 2, 3, 7, 8, 14, 15, 30, 31, 90].map(ageBucket)).toEqual([
      '0-2',
      '0-2',
      '3-7',
      '3-7',
      '8-14',
      '8-14',
      '15-30',
      '15-30',
      '31+',
      '31+',
    ]);
  });
  it('gives every stage and bucket, zeros included, and sums by cell', () => {
    const grid = ageingGrid(
      ['verify', 'pay'],
      [
        { stage: 'verify', submittedOn: '2026-08-25', amountPaise: 100n },
        { stage: 'verify', submittedOn: '2026-08-26', amountPaise: 50n },
        { stage: 'pay', submittedOn: '2026-07-01', amountPaise: 7n },
      ],
      '2026-08-26',
    );
    expect(grid).toHaveLength(10);
    expect(grid.find((c) => c.stage === 'verify' && c.bucket === '0-2')).toMatchObject({
      count: 2,
      amountPaise: 150n,
    });
    expect(grid.find((c) => c.stage === 'pay' && c.bucket === '31+')).toMatchObject({
      count: 1,
      amountPaise: 7n,
    });
    expect(grid.reduce((a, c) => a + c.count, 0)).toBe(3);
  });
});

describe('money and dates', () => {
  it('formats and parses without floats', () => {
    expect(inr(123_456_789n)).toBe('12,34,567.89');
    expect(plainRupees(5n)).toBe('0.05');
    expect(parseRupees('1,234.5')).toBe(123_450n);
    expect(() => parseRupees('1.234')).toThrow();
    expect(dayFirst('2026-09-30')).toBe('30 Sept 2026');
  });
});

describe('Tally file', () => {
  it('debits expense ledgers and credits the way it was paid, to the paisa', () => {
    const xml = tallyFile('Demo Co & Sons', [
      {
        type: 'Payment',
        number: 'WPX-EXP-26-27-00001',
        date: '2026-08-31',
        narration: 'Expense claim WPX-EXP-26-27-00001',
        debits: [
          { ledger: 'Staff Meals', amount: 100_000n, costCentre: null },
          { ledger: 'Lodging <A>', amount: 600_001n, costCentre: 'Operations' },
        ],
        creditLedger: 'Bank',
      },
    ]);
    expect(xml).toContain('<SVCURRENTCOMPANY>Demo Co &amp; Sons</SVCURRENTCOMPANY>');
    expect(xml).toContain('<DATE>20260831</DATE>');
    expect(xml).toContain('<AMOUNT>-1000.00</AMOUNT>');
    expect(xml).toContain('<LEDGERNAME>Lodging &lt;A&gt;</LEDGERNAME>');
    expect(xml).toContain('<AMOUNT>7000.01</AMOUNT>');
    expect(xml).toContain('<NAME>Operations</NAME>');
  });
});

describe('voucher', () => {
  const data: VoucherData = {
    serial: 'WPX-EXP-26-27-00001',
    kind: 'regular',
    status: 'paid',
    claimant: 'Asha Pillai Demo-Exp',
    employeeCode: 'WPX0001',
    department: 'Operations',
    purpose: 'Site visit',
    submittedOn: '2026-08-26',
    bills: [
      {
        lineNo: 1,
        date: '2026-08-20',
        category: 'Meals',
        vendor: 'Demo Cafe',
        billNumber: 'B-1',
        description: 'Lunch',
        claimed: 145_000n,
        accepted: 100_000n,
        status: 'reduced',
        flagged: true,
      },
    ],
    claimed: 145_000n,
    approved: 100_000n,
    taxable: 100_000n,
    route: 'separate',
    paidOn: '2026-08-31',
    paidReference: 'UTR-DEMO-1',
    originalsRequired: true,
    originalsReceivedOn: '2026-08-29',
    originalsReceivedBy: 'Vera Verifier',
    verifiedBy: 'Vera Verifier',
    approvedBy: 'Lata Shah',
    billsPending: false,
  };
  it('carries the serial and the QR of the reference only', () => {
    const body = claimVoucherBody(data);
    expect(body).toContain('WPX-EXP-26-27-00001');
    expect(body).toContain('<svg');
    expect(body).toContain('1,450.00');
    expect(body).toContain('Originals received on 29 Aug 2026');
    expect(referenceQr('WPX-EXP-26-27-00001')).toContain('<svg');
    // The QR is built from the reference text alone: the same reference gives the same picture whatever the claim holds.
    expect(referenceQr(data.serial)).toBe(referenceQr('WPX-EXP-26-27-00001'));
    expect(referenceQr('A')).not.toBe(referenceQr('B'));
  });
  it('escapes what people typed', () => {
    const body = claimVoucherBody({ ...data, purpose: '<script>alert(1)</script>' });
    expect(body).not.toContain('<script>');
  });
});
