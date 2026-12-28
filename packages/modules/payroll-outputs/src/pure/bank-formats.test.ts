import { describe, expect, it } from 'vitest';
import { DEMO_DELIMITED_LAYOUT, DEMO_FIXED_LAYOUT } from '../demo-layouts';
import { BANK_FORMATS, GENERIC_DELIMITED, GENERIC_FIXED } from './bank-formats';
import { parseResponse, renderBankFile, type BankFileContext, type PayoutRow } from './bankfile';
import { layoutSchema, validateLayout, type LayoutDefinition } from './layout';

/* Invented people and accounts. */
const CTX: BankFileContext = {
  debit: { number: '900011112222', ifsc: 'DEMO0000001', name: 'Demo Works Private Limited' },
  valueDate: '2026-08-31',
  fileDate: '2026-08-31',
  batch: '11',
  periodFrom: '2026-08-01',
  payDate: '2026-08-31',
};
const ROWS: PayoutRow[] = [
  {
    reference: 'S2608R0101-0001',
    beneficiaryName: 'Asha Example',
    accountNumber: '111122223333',
    ifsc: 'DEMO0000002',
    bankName: 'Demo Bank',
    accountType: 'savings',
    amount: 4_512_350n,
  },
  {
    reference: 'S2608R0101-0002',
    beneficiaryName: 'Ravi, Example',
    accountNumber: '444455556666',
    ifsc: 'DEMO0000003',
    bankName: 'Demo Bank',
    accountType: 'savings',
    amount: 3_000_005n,
  },
];

const written = (layout: LayoutDefinition): string => {
  const built = renderBankFile(layout, CTX, ROWS);
  if (!built.ok) throw new Error(JSON.stringify(built.problems));
  return built.text;
};

describe('bank format registry', () => {
  it('holds usable definitions with their own keys', () => {
    expect(new Set(BANK_FORMATS.map((f) => f.key)).size).toBe(BANK_FORMATS.length);
    for (const f of BANK_FORMATS) {
      expect(layoutSchema.parse(f.definition)).toEqual(f.definition);
      expect(validateLayout(f.definition)).toEqual([]);
      expect(f.source.length).toBeGreaterThan(0);
    }
  });

  it('writes the generic delimited file with its column row and totals', () => {
    expect(written(GENERIC_DELIMITED)).toBe(
      [
        'Serial,Beneficiary name,Account number,IFSC,Amount,Payment reference,Narration,Debit account,Value date',
        '1,Asha Example,111122223333,DEMO0000002,45123.50,S2608R0101-0001,Salary August 2026,900011112222,2026-08-31',
        '2,"Ravi, Example",444455556666,DEMO0000003,30000.05,S2608R0101-0002,Salary August 2026,900011112222,2026-08-31',
        'TOTAL,2,75123.55',
        '',
      ].join('\r\n'),
    );
  });

  it('writes the generic fixed width file, every line at its width, with header and trailer totals', () => {
    const [header, first, second, trailer, end] = written(GENERIC_FIXED).split('\r\n');
    expect(header).toBe(`H${'900011112222'.padEnd(34)}31082026000002000000000007512355`);
    expect(first).toBe(
      'D000001' +
        'ASHA EXAMPLE'.padEnd(60) +
        '111122223333'.padEnd(34) +
        'DEMO0000002' +
        '000000004512350' +
        'S2608R0101-0001'.padEnd(20) +
        'SALARY AUGUST 2026'.padEnd(30),
    );
    expect(second).toHaveLength(first!.length);
    expect(trailer).toBe('T000002000000000007512355');
    expect(end).toBe('');
  });

  it('reads each format’s answer file', () => {
    const delimited = parseResponse(
      GENERIC_DELIMITED.response!,
      'Reference,Status,Reason,Date\r\nS2608R0101-0001,SUCCESS,,2026-09-01\r\nS2608R0101-0002,FAILED,Account closed,2026-09-01\r\n',
    );
    expect(delimited.problems).toEqual([]);
    expect(delimited.rows.map((r) => [r.reference, r.status, r.reason])).toEqual([
      ['S2608R0101-0001', 'paid', null],
      ['S2608R0101-0002', 'failed', 'Account closed'],
    ]);
    const fixed = parseResponse(
      GENERIC_FIXED.response!,
      `${'S2608R0101-0001'.padEnd(20)}${'SUCCESS'.padEnd(8)}01092026\r\n`,
    );
    expect(fixed.problems).toEqual([]);
    expect(fixed.rows[0]).toMatchObject({ status: 'paid', date: '2026-09-01' });
  });

  // The files companies already send are what they were, byte for byte.
  it('leaves the existing delimited and fixed width files unchanged', () => {
    expect(written(DEMO_DELIMITED_LAYOUT)).toBe(
      'Payment reference,Beneficiary name,Account number,IFSC,Amount,Narration,Value date\r\n' +
        'S2608R0101-0001,Asha Example,111122223333,DEMO0000002,45123.50,Salary August 2026,31/08/2026\r\n' +
        'S2608R0101-0002,"Ravi, Example",444455556666,DEMO0000003,30000.05,Salary August 2026,31/08/2026\r\n' +
        'TOTAL,2,75123.55\r\n',
    );
    expect(written(DEMO_FIXED_LAYOUT)).toBe(
      'H900011112222    20260831000011\n' +
        `D000001S2608R0101-0001 ${'ASHA EXAMPLE'.padEnd(30)}${'111122223333'.padEnd(18)}DEMO0000002000000004512350SALARY AUGUST 2026  \n` +
        `D000002S2608R0101-0002 ${'RAVI, EXAMPLE'.padEnd(30)}${'444455556666'.padEnd(18)}DEMO0000003000000003000005SALARY AUGUST 2026  \n` +
        'T000002000000000007512355\n',
    );
  });
});
