import { describe, expect, it } from 'vitest';
import { totalsOnlyLines, totalsOnlyTds } from './head-detail';

const line = (key: string, amount: string, role = 'deduction') => ({
  key,
  label: key,
  role,
  amount,
  reference: null,
});

const YEAR = [
  line('salary.current.this_period', '30000000', 'income'),
  line('salary.previous_employer', '40000000', 'income'),
  line('salary.gross', '400000000', 'total'),
  line('exempt.hra.1', '20000000', 'exempt'),
  line('exempt.allowances', '100000', 'exempt'),
  line('deduction.professional_tax', '250000'),
  line('salary.net', '379650000', 'total'),
  line('deduction.standard', '5000000'),
  line('income.house_property', '-20000000', 'income'),
  line('deduction.health_self', '2500000'),
  line('deduction.donations', '500000'),
  line('deduction.total', '3000000', 'total'),
  line('income.taxable', '351650000', 'total'),
  line('tax.annual', '1000000', 'total'),
  // A line added later is hidden until it is listed.
  line('deduction.new_head_total_of_something', '1'),
  line('claim.something', '1'),
];

describe('a tax sheet for someone who does not verify declarations', () => {
  it('keeps the totals and drops every claim line', () => {
    const shown = totalsOnlyLines(YEAR);
    expect(shown.map((l) => [l.key, l.amount])).toEqual([
      // This employer's salary lines go too: beside them an earlier employer's salary is the rest.
      ['salary.gross', '400000000'],
      ['exempt.total', '20100000'],
      ['deduction.professional_tax', '250000'],
      ['salary.net', '379650000'],
      ['deduction.standard', '5000000'],
      // Heads and home-loan interest together.
      ['deduction.total', '23000000'],
      ['income.taxable', '351650000'],
      ['tax.annual', '1000000'],
    ]);
  });

  it('adds what an earlier employer deducted into one figure', () => {
    const shown = totalsOnlyTds([
      line('tds.annual_tax', '1000000', 'tax'),
      line('tds.deducted_here', '100000', 'credit'),
      line('tds.deducted_previous', '2000', 'credit'),
      line('tds.this_period', '50000', 'total'),
    ]);
    expect(shown.map((l) => [l.key, l.amount])).toEqual([
      ['tds.annual_tax', '1000000'],
      ['tds.deducted_here', '102000'],
      ['tds.this_period', '50000'],
    ]);
  });
});
