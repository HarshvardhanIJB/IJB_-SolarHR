import { describe, expect, it } from 'vitest';
import { TEAM } from './fixtures';
import {
  assemblePayslip,
  selectEarlier,
  slipAmounts,
  taxSummaryOf,
  ytdBefore,
  type PayslipSource,
  carriedOf,
} from './payslip';
import type { StoredLine } from './register';
import { DEFAULT_PAYSLIP_LAYOUT } from './layout-model';
import { payslipBody, slipFileName, slipTitle } from './payslip-html';

const source = (before = ytdBefore([])): PayslipSource => ({
  kind: 'regular',
  period: { from: '2026-08-01', to: '2026-08-31' },
  payDate: '2026-08-31',
  employer: {
    name: 'Demo Helios',
    legalName: 'Demo Helios Energy Pvt Ltd',
    addressLines: ['1 Test Road'],
  },
  employee: {
    name: 'Person 2',
    employeeCode: 'C2',
    title: 'Engineer',
    department: 'Projects',
    grade: 'L5',
    location: 'Pune',
    joined: '2026-08-10',
    pan: 'XXXXXX1234',
    uan: null,
  },
  bank: 'Demo Bank ••••0202',
  days: { employed: '22', payable: '21', lossOfPay: '1' },
  lines: TEAM[1]!.lines,
  totals: TEAM[1]!.totals,
  tax: null,
  before,
  unverifiedRules: [],
  releasedFrom: null,
});

describe('payslip assembly', () => {
  const slip = assemblePayslip(source());
  it('puts every stored line in its column, with the period of a late loss of pay shown', () => {
    expect(slip.earnings.map((l) => [l.label, l.amount, l.forPeriod])).toEqual([
      ['Basic', 4_000_050n, null],
      ['Late loss of pay for July 2026: Basic', -133_333n, '2026-07-01'],
    ]);
    expect(slip.deductions.map((l) => l.label)).toEqual(['PF (employee)']);
    expect(slip.employerLines.map((l) => l.label)).toEqual(['PF (employer)']);
  });
  it('copies the totals and writes the net in words', () => {
    expect(slip.totals.gross).toBe(3_866_717n);
    expect(slip.totals.net).toBe(3_386_717n);
    expect(slip.netInWords).toBe(
      'Rupees Thirty-Three Thousand Eight Hundred Sixty-Seven and Seventeen Paise Only',
    );
  });
  it('year to date adds this slip to the earlier slips by line', () => {
    const earlier = assemblePayslip(source());
    const later = assemblePayslip(source(ytdBefore([earlier, earlier])));
    expect(later.totals.ytdGross).toBe(3n * 3_866_717n);
    expect(later.earnings[0]!.ytd).toBe(3n * 4_000_050n);
    expect(later.deductions[0]!.ytd).toBe(3n * 480_000n);
    expect(slipAmounts(later).get('earning.basic')).toBe(4_000_050n);
  });
  it('year to date restarts at the tax year boundary', () => {
    const slips = [
      { periodFrom: '2026-03-01', lockedAt: '2026-03-31T10:00:00Z', id: 'mar' },
      { periodFrom: '2026-04-01', lockedAt: '2026-04-30T10:00:00Z', id: 'apr' },
      { periodFrom: '2026-05-01', lockedAt: '2026-05-31T10:00:00Z', id: 'may' },
      { periodFrom: '2026-06-01', lockedAt: '2026-06-30T10:00:00Z', id: 'jun-later' },
    ];
    const got = selectEarlier(slips, {
      taxYearStart: '2026-04-01',
      lockedAt: '2026-06-01T00:00:00Z',
    });
    expect(got.map((s) => s.id)).toEqual(['apr', 'may']);
    expect(selectEarlier(slips, { taxYearStart: null, lockedAt: '2026-07-01T00:00:00Z' })).toEqual(
      [],
    );
  });
  it("a release slip's year to date is the held month's tax year, wherever the pay is released", () => {
    // March 2026 held (tax year 2025-04-01 to 2026-03-31, as the held run's tax sheet stored it).
    const slips = [
      { periodFrom: '2025-04-01', lockedAt: '2025-04-30T10:00:00Z', id: 'apr25' },
      { periodFrom: '2026-02-01', lockedAt: '2026-02-28T10:00:00Z', id: 'feb26' },
      { periodFrom: '2026-04-01', lockedAt: '2026-04-30T10:00:00Z', id: 'apr26' },
      { periodFrom: '2026-05-01', lockedAt: '2026-05-31T10:00:00Z', id: 'may26' },
    ];
    const heldYear = { taxYearStart: '2025-04-01', taxYearEnd: '2026-03-31' };
    // Released in the April regular run (locked 30 April, same as April's own slip).
    expect(
      selectEarlier(slips, { ...heldYear, lockedAt: '2026-04-30T10:00:00Z' }).map((s) => s.id),
    ).toEqual(['apr25', 'feb26']);
    // Released in a June supplementary run: April and May 2026 are the new year's, not March's.
    expect(
      selectEarlier(slips, { ...heldYear, lockedAt: '2026-06-15T10:00:00Z' }).map((s) => s.id),
    ).toEqual(['apr25', 'feb26']);
    // The paying run's own year would have counted April and May 2026 instead (the defect).
    expect(
      selectEarlier(slips, { taxYearStart: '2026-04-01', lockedAt: '2026-06-15T10:00:00Z' }).map(
        (s) => s.id,
      ),
    ).toEqual(['apr26', 'may26']);
  });
  it('a release slip says so in its title and file name', () => {
    const own = { period: { from: '2026-08-01', to: '2026-08-31' }, releasedFrom: null };
    const held = { ...own, releasedFrom: '2026-08-01' };
    expect(slipTitle(own)).toBe('Payslip August 2026');
    expect(slipTitle(held)).toBe('Payslip August 2026 (held pay released)');
    expect(slipFileName(own)).toBe('payslip-2026-08.pdf');
    expect(slipFileName(held)).toBe('payslip-2026-08-held-pay.pdf');
  });
  it('the tax summary comes from the stored sheet', () => {
    const tax = taxSummaryOf({
      taxYear: '2026-27',
      regime: { applied: 'new' },
      regimes: [
        { regime: 'old', annualTax: '999', lines: [] },
        {
          regime: 'new',
          annualTax: '123456',
          lines: [{ key: 'income.taxable', amount: '2000000' }],
        },
      ],
      tds: {
        amount: '10000',
        lines: [
          { key: 'tds.deducted_here', amount: '5000' },
          { key: 'tds.deducted_previous', amount: '1000' },
        ],
      },
    });
    expect(tax).toEqual({
      regime: 'new',
      taxYear: '2026-27',
      taxableIncome: 2_000_000n,
      taxForYear: 123_456n,
      deductedSoFar: 6000n,
      thisPeriod: 10_000n,
    });
  });
  it('shows the UAN and the ESI number, masked, when the person has them (and nothing when not)', () => {
    const base = source();
    const withIds = payslipBody(
      assemblePayslip({
        ...base,
        employee: { ...base.employee, uan: 'XXXXXXXX3456', esic: 'XXXXXX7890' },
      }),
    );
    expect(withIds).toContain('UAN');
    expect(withIds).toContain('XXXXXXXX3456');
    expect(withIds).toContain('ESI number');
    expect(withIds).toContain('XXXXXX7890');
    const without = payslipBody(assemblePayslip(base));
    expect(without).not.toContain('ESI number');
    expect(without).not.toContain('UAN');
  });
  it('the printed body shows each section, escapes text, and notes supplementary and unverified rules', () => {
    const data = assemblePayslip({
      ...source(),
      kind: 'supplementary',
      unverifiedRules: ['Income tax <slabs>'],
      releasedFrom: '2026-07-01',
      tax: taxSummaryOf({
        taxYear: '2026-27',
        regime: { applied: 'old' },
        regimes: [{ regime: 'old', annualTax: '5', lines: [] }],
        tds: { amount: '0', lines: [] },
      }),
    });
    const html = payslipBody(data);
    expect(html).toContain('Supplementary payslip');
    expect(html).toContain('₹33,867.17');
    expect(html).toContain('Rupees Thirty-Three Thousand');
    expect(html).toContain('Late loss of pay');
    expect(html).toContain('Paid by the employer');
    // The default counts the rules not yet verified; a layout that lists them names each.
    expect(html).toContain('1 rule used in this calculation is not yet verified.');
    expect(payslipBody(data, { ...DEFAULT_PAYSLIP_LAYOUT, rulesNote: undefined })).toContain(
      'Income tax &lt;slabs&gt;',
    );
    expect(html).toContain('releases pay that was held from July 2026');
    expect(html).toContain('Old regime');
    expect(html).not.toContain('<slabs>');
  });
});

describe('a payment advice for someone paid after they left (WP-39)', () => {
  const advice = assemblePayslip({
    ...source(),
    kind: 'supplementary',
    days: { employed: '0', payable: '0', lossOfPay: '0' },
    afterExit: { exitDate: '2026-07-31' },
  });
  it('has no days, keeps the lines and totals, and names the last day', () => {
    expect(advice.days).toBeNull();
    expect(advice.afterExit).toEqual({ exitDate: '2026-07-31' });
    expect(advice.totals.net).toBe(TEAM[1]!.totals.net);
  });
  it('prints as a payment advice saying when they left, with no days and no kind mark', () => {
    const html = payslipBody(advice);
    expect(html).toContain('<div class="title">Payment advice</div>');
    expect(html).toContain('Left on');
    expect(html).toContain('31 Jul 2026');
    expect(html).toContain('You left on 31 Jul 2026.');
    expect(html).not.toContain('Days paid');
    expect(html).not.toContain('Supplementary payslip');
    expect(payslipBody(assemblePayslip(source()))).toContain('<div class="title">Payslip</div>');
  });
  it('is titled and named as a payment advice, apart from a payslip of the same month', () => {
    const month = advice.period.from.slice(0, 7);
    expect(slipTitle(advice)).toMatch(/^Payment advice [A-Z][a-z]+ \d{4}$/);
    expect(slipFileName(advice)).toBe(`payment-advice-${month}.pdf`);
    expect(slipFileName(assemblePayslip(source()))).toBe(`payslip-${month}.pdf`);
  });
});

describe('a deduction only partly taken', () => {
  const line = (code: string, label: string, amount: bigint): StoredLine => ({
    code,
    section: 'recoveries',
    effect: 'deduction',
    label,
    amount,
    forPeriod: null,
  });

  it('is named by the line it was cut from, with what was taken, what waits and why', () => {
    const lines = [
      line('recovery.src.loans.iab', 'Loan LN-1, instalment 2 of 3', 2_000_000n),
      line('carried.src.loans.icd', 'Loan LN-1, instalment 1 of 3, carried', 63_800n),
    ];
    const carried = carriedOf(lines, [
      { code: 'src.loans.icd', amount: '1245100', reason: 'DEDUCTION_CAP' },
      { code: 'negative_net', amount: '1', reason: 'NEGATIVE_NET' },
    ]);
    expect(carried).toEqual([
      {
        label: 'Loan LN-1, instalment 1 of 3, carried',
        taken: 63_800n,
        carried: 1_245_100n,
        reason: 'DEDUCTION_CAP',
      },
    ]);
  });
});

describe('a negative net on the slip', () => {
  it('is in "carried to a later month", as the adjustment it was made with', () => {
    const lines: StoredLine[] = [
      {
        code: 'adjustment.negative_net',
        section: 'adjustments',
        effect: 'earning',
        label: 'Deductions more than pay',
        amount: 150_000n,
        forPeriod: null,
      },
    ];
    const carried = carriedOf(lines, [
      { code: 'negative_net', amount: '150000', reason: 'NEGATIVE_NET' },
    ]);
    expect(carried).toEqual([
      { label: 'Deductions more than pay', taken: 0n, carried: 150_000n, reason: 'NEGATIVE_NET' },
    ]);
    // Through the slip as it is assembled and printed.
    const html = payslipBody(assemblePayslip({ ...source(), lines, carried }));
    expect(html).toContain('Carried to a later month');
    expect(html).toContain('deductions were more than the pay');
    expect(html).not.toContain('Taken this month');
  });
});
