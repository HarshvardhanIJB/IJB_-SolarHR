import {
  DEFAULT_SETTLEMENT_LAYOUT,
  parseDocumentLayout,
  type LineRow,
  type SettlementField,
} from '@solarhr/module-payroll-outputs/pure';
import { describe, expect, it } from 'vitest';
import { statementBody } from './statement';
// main's standard statement, verbatim, which the default layout must print exactly. When main
// changes it, refresh it in one step and never edit it by hand:
//   git show origin/main:packages/modules/settlements/src/pure/statement.ts \
//     > packages/modules/settlements/src/pure/statement.frozen.ts
import * as before from './statement.frozen';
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

/** A company's sheet, set entirely as data. Every word is invented. */
const target = parseDocumentLayout('settlement', {
  ...DEFAULT_SETTLEMENT_LAYOUT,
  design: 'sheet',
  title: 'CLOSING ACCOUNT ON EXIT',
  frame: 'logo',
  header: [
    one('name', 'Full name of the person'),
    one('address', 'Home'),
    two(['joiningDate', 'First working day'], ['designation', 'Role held']),
    two(['leavingDate', 'Last working day'], ['employeeCode', 'Staff number']),
    two(['reason', 'Why they left'], ['paidDays', 'Days attended']),
    two(['noticeRecovery', 'Recovered for notice'], ['leaveBalance', 'Privilege leave left']),
  ],
  leaveTypes: ['EL'],
  earningsHeading: 'Owed',
  amountHeading: 'Rupees',
  deductionsHeading: 'Taken',
  earnings: [
    row('Base pay + DA', ['earning.basic']),
    row('Unused leave paid', ['oneoff.src.settlement.encash*']),
    row('Service gratuity', ['oneoff.src.settlement.gratuity*']),
  ],
  deductions: [
    row('Retirement fund', ['pf.employee']),
    row('Work tax (state)', ['pt.employee']),
    row('Unserved notice pay', ['recovery.src.settlement.notice_recovery']),
  ],
  gross: { label: 'Total owed to you (A)', decimals: 0 },
  totalDeductions: { label: 'Total taken back (B)', decimals: 0 },
  net: { label: 'To be paid (A less B)', decimals: 0 },
  symbol: false,
  words: { show: true, label: 'Spelt out', style: 'rupees_first' },
  signatures: ['Written up by', 'Looked over by', 'Signed off by'],
});

describe('a company’s settlement sheet', () => {
  it('prints the fields, rows, totals, words and signatures in order', () => {
    expect(text(statementSheetBody(sampleStatement(), target))).toBe(
      [
        'CLOSING ACCOUNT ON EXIT',
        'Full name of the person | Sample Person',
        'Home | 12 Sample Street, Pune 411001',
        'First working day | 01 Apr 2021 | Role held | Site Engineer',
        'Last working day | 18 Oct 2026 | Staff number | S001',
        'Why they left | Resignation | Days attended | 14',
        'Recovered for notice | 6,000 | Privilege leave left | 12',
        'Owed | Rupees | Taken | Rupees',
        'Base pay + DA | 18,000 | Retirement fund | 1,800',
        'Unused leave paid | 7,200 | Work tax (state) | 200',
        'Service gratuity | 51,923 | Unserved notice pay | 6,000',
        // A line no row names is never lost: it gets an "other" row.
        'Other earnings | 900.00 | Other deductions | 2,500.00',
        'Total owed to you (A) | 78,023 | Total taken back (B) | 10,500',
        'To be paid (A less B) | 67,523',
        'Spelt out Rupees Sixty-Seven Thousand Five Hundred Twenty-Three Only',
        // Nothing held and nothing owed: the table's net is what is paid, and is not said twice.
        'Written up by | Looked over by | Signed off by',
      ].join(' | ') + ' |',
    );
  });

  it('prints what payroll pays, with held pay and what is still owed named beside it', () => {
    const d = sampleStatement();
    const held = [{ label: 'Held pay of September 2026', amount: 100_000n }];
    const shown = text(
      statementSheetBody(
        {
          ...d,
          held,
          payable: d.payable + 100_000n,
          recoverable: 50_000n,
          net: d.net + 100_000n - 50_000n,
        },
        target,
      ),
    );
    expect(shown).toContain(
      [
        'Pay held earlier, paid now: Held pay of September 2026 | 1,000',
        'Paid to you by payroll | 68,523',
        'Due from you separately (not deducted) | 500',
        'Net position | 68,023',
      ].join(' | '),
    );
    // Held pay alone: the amount paid, and no "net position" that would say it again.
    const only = text(statementSheetBody({ ...d, held, payable: d.payable + 100_000n }, target));
    expect(only).toContain('Paid to you by payroll | 68,523');
    expect(only).not.toContain('Net position');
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
    const variants = [
      d,
      {
        ...d,
        held: [{ label: 'Held pay of September 2026', amount: 100_000n }],
        payable: d.payable + 100_000n,
        recoverable: 50_000n,
        notes: ['A note on this settlement.'],
      },
    ];
    for (const v of variants)
      expect(statementDocumentBody(v, DEFAULT_SETTLEMENT_LAYOUT)).toBe(before.statementBody(v));
    // The figures only a sheet prints change nothing on the standard statement.
    const without = { ...d };
    delete without.sheet;
    expect(statementBody(d)).toBe(statementBody(without));
  });
});
