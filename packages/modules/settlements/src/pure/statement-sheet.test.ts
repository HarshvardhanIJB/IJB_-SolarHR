import {
  DEFAULT_SETTLEMENT_LAYOUT,
  parseDocumentLayout,
  type LineRow,
  type SettlementField,
} from '@solarhr/module-payroll-outputs/pure';
import { describe, expect, it } from 'vitest';
import { statementBody } from './statement';
import { sampleStatement, statementDocumentBody, statementSheetBody } from './statement-sheet';

const text = (html: string) =>
  html
    .replace(/<style>[\s\S]*?<\/style>/g, '')
    .replace(/<\/(td|th|tr|div|p|h1)>/g, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/(\s*\|\s*)+/g, ' | ')
    .replace(/\s+/g, ' ')
    .trim();

const row = (label: string, lines: string[]): LineRow => ({
  label,
  lines,
  other: false,
  always: true,
  empty: 'zero',
  decimals: 0,
});
const one = (source: SettlementField, label: string) => [{ source, label, empty: '' }];
const two = (a: [SettlementField, string], b: [SettlementField, string]) => [
  ...one(...a),
  ...one(...b),
];

/** The sheet the company described, set entirely as data. */
const target = parseDocumentLayout('settlement', {
  ...DEFAULT_SETTLEMENT_LAYOUT,
  design: 'sheet',
  title: 'FULL AND FINAL SETTLEMENT',
  frame: 'logo',
  header: [
    one('name', 'Name of the Employee'),
    one('address', 'Address'),
    two(['joiningDate', 'Date of Joining'], ['designation', 'Designation']),
    two(['leavingDate', 'Date of Leaving'], ['employeeCode', 'Employee ID']),
    two(['reason', 'Reason'], ['presentDays', 'Present days']),
    two(['noticeRecovery', 'Notice period recovery'], ['leaveBalance', 'Leave balance (EL)']),
  ],
  leaveTypes: ['EL'],
  deductionsHeading: 'Deductions',
  earnings: [
    row('Basic + DA', ['earning.basic']),
    row('Leave Encashment', ['oneoff.src.settlement.encash*']),
    row('Gratuity', ['oneoff.src.settlement.gratuity*']),
  ],
  deductions: [
    row('PF Contribution', ['pf.employee']),
    row('Professional Tax', ['pt.employee']),
    row('Notice Pay Recovery', ['recovery.src.settlement.notice_recovery']),
  ],
  gross: { label: 'Gross Salary (A)', decimals: 0 },
  totalDeductions: { label: 'Total Deductions (B)', decimals: 0 },
  net: { label: 'Net Salary (A-B)', decimals: 0 },
  symbol: false,
  words: { show: true, label: 'In Words', style: 'rupees_first' },
  signatures: ['Prepared By', 'Verified By', 'Approved By'],
});

describe('a company’s settlement sheet', () => {
  it('prints the fields, rows, totals, words and signatures in order', () => {
    expect(text(statementSheetBody(sampleStatement(), target))).toBe(
      [
        'FULL AND FINAL SETTLEMENT',
        'Name of the Employee | Sample Person',
        'Address | 12 Sample Street, Pune 411001',
        'Date of Joining | 01 Apr 2021 | Designation | Site Engineer',
        'Date of Leaving | 18 Oct 2026 | Employee ID | S001',
        'Reason | Resignation | Present days | 14',
        'Notice period recovery | 6,000 | Leave balance (EL) | 12',
        'Earnings | Amount | Deductions | Amount',
        'Basic + DA | 18,000 | PF Contribution | 1,800',
        'Leave Encashment | 7,200 | Professional Tax | 200',
        'Gratuity | 51,923 | Notice Pay Recovery | 6,000',
        // A line no row names is never lost: it gets an "other" row.
        'Other earnings | 900.00 | Other deductions | 2,500.00',
        'Gross Salary (A) | 78,023 | Total Deductions (B) | 10,500',
        'Net Salary (A-B) | 67,523',
        'In Words Rupees Sixty-Seven Thousand Five Hundred Twenty-Three Only',
        'Prepared By | Verified By | Approved By',
      ].join(' | ') + ' |',
    );
  });

  it('shows pay held and money still owed under the table, with the net position', () => {
    const d = sampleStatement();
    const shown = text(
      statementSheetBody(
        {
          ...d,
          held: [{ label: 'Held pay of September 2026', amount: 100_000n }],
          recoverable: 50_000n,
          net: d.net + 100_000n - 50_000n,
        },
        target,
      ),
    );
    expect(shown).toContain('Pay held earlier, paid now: Held pay of September 2026 | 1,000');
    expect(shown).toContain('Due from you separately (not deducted) | 500');
    expect(shown).toContain('Net position | 68,023');
  });

  it('masks the numbers unless the full ones are given', () => {
    const layout = { ...target, header: [...target.header, one('pan', 'PAN')] };
    expect(text(statementSheetBody(sampleStatement(), layout))).toContain('PAN | XXXXXX123X');
    expect(text(statementSheetBody(sampleStatement(), layout, { pan: 'ABCPE1234F' }))).toContain(
      'PAN | ABCPE1234F',
    );
  });

  it('leaves the standard statement exactly as it was', () => {
    const d = sampleStatement();
    expect(statementDocumentBody(d, DEFAULT_SETTLEMENT_LAYOUT)).toBe(statementBody(d));
    // The figures only a sheet prints change nothing on the standard statement.
    const without = { ...d };
    delete without.sheet;
    expect(statementBody(d)).toBe(statementBody(without));
  });
});
