import { describe, expect, it } from 'vitest';
import { DEMO_DELIMITED_LAYOUT, DEMO_FIXED_LAYOUT } from '../demo-layouts';
import {
  parseResponse,
  renderBankFile,
  splitDelimited,
  type BankFileContext,
  type PayoutRow,
} from './bankfile';
import { layoutSchema, validateLayout } from './layout';

const ctx: BankFileContext = {
  debit: { number: '9000012345678', ifsc: 'DEMO0000001', name: 'Demo Helios Energy' },
  valueDate: '2026-08-31',
  fileDate: '2026-08-30',
  batch: '7',
  periodFrom: '2026-08-01',
  payDate: '2026-08-31',
};
const rows: PayoutRow[] = [
  {
    reference: 'SAL2608-0001',
    beneficiaryName: 'Asha Rao',
    accountNumber: '5000100000101',
    ifsc: 'DEMO0000002',
    bankName: 'Demo Bank',
    accountType: 'savings',
    amount: 4_567_890n,
  },
  {
    reference: 'SAL2608-0002',
    beneficiaryName: 'Bala "BK" Krishnan, Jr',
    accountNumber: '5000100000202',
    ifsc: 'DEMO0000003',
    bankName: 'Demo Bank',
    accountType: 'savings',
    amount: 100n,
  },
];

describe('layouts as data', () => {
  it('both demo layouts are valid', () => {
    expect(validateLayout(layoutSchema.parse(DEMO_DELIMITED_LAYOUT))).toEqual([]);
    expect(validateLayout(layoutSchema.parse(DEMO_FIXED_LAYOUT))).toEqual([]);
  });
  it('reports what a layout lacks', () => {
    const bad = layoutSchema.parse({
      ...DEMO_FIXED_LAYOUT,
      detail: [{ field: 'amount' }],
      header: null,
      trailer: null,
    });
    const codes = validateLayout(bad).map((p) => `${p.code}:${p.field}`);
    expect(codes).toContain('LAYOUT_MISSING_FIELD:accountNumber');
    expect(codes).toContain('LAYOUT_NO_WIDTH:detail.amount');
  });
});

describe('delimited file', () => {
  const built = renderBankFile(layoutSchema.parse(DEMO_DELIMITED_LAYOUT), ctx, rows);
  it('writes headings, escaped values and a trailer with count and total', () => {
    if (!built.ok) throw new Error('refused');
    expect(built.text.split('\r\n')).toEqual([
      'Payment reference,Beneficiary name,Account number,IFSC,Amount,Narration,Value date',
      'SAL2608-0001,Asha Rao,5000100000101,DEMO0000002,45678.90,Salary August 2026,31/08/2026',
      'SAL2608-0002,"Bala ""BK"" Krishnan, Jr",5000100000202,DEMO0000003,1.00,Salary August 2026,31/08/2026',
      'TOTAL,2,45679.90',
      '',
    ]);
    expect(built.count).toBe(2);
    expect(built.total).toBe(4_567_990n);
    expect(built.controlHash).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){3}$/);
  });
  it('is deterministic', () => {
    const again = renderBankFile(layoutSchema.parse(DEMO_DELIMITED_LAYOUT), ctx, rows);
    expect(again.ok && built.ok && again.sha256 === built.sha256).toBe(true);
  });
  it('refuses a value that does not fit instead of cutting it', () => {
    const long = { ...rows[0]!, beneficiaryName: 'A'.repeat(41) };
    const refused = renderBankFile(layoutSchema.parse(DEMO_DELIMITED_LAYOUT), ctx, [long]);
    expect(refused).toEqual({
      ok: false,
      problems: [{ code: 'TOO_LONG', reference: 'SAL2608-0001', field: 'beneficiaryName' }],
    });
  });
  it('refuses characters the file cannot hold, empty files, duplicates and zero amounts', () => {
    const layout = layoutSchema.parse(DEMO_DELIMITED_LAYOUT);
    expect(renderBankFile(layout, ctx, [{ ...rows[0]!, beneficiaryName: 'Ásha' }])).toMatchObject({
      ok: false,
      problems: [{ code: 'NOT_ASCII' }],
    });
    expect(renderBankFile(layout, ctx, [{ ...rows[0]!, beneficiaryName: 'A\nB' }])).toMatchObject({
      ok: false,
      problems: [{ code: 'BAD_CHARACTER' }],
    });
    expect(renderBankFile(layout, ctx, [])).toMatchObject({ ok: false });
    expect(renderBankFile(layout, ctx, [rows[0]!, rows[0]!])).toMatchObject({
      ok: false,
      problems: [{ code: 'DUPLICATE_REFERENCE' }],
    });
    expect(renderBankFile(layout, ctx, [{ ...rows[0]!, amount: 0n }])).toMatchObject({
      ok: false,
      problems: [{ code: 'BAD_AMOUNT' }],
    });
  });
});

describe('fixed width file', () => {
  const layout = layoutSchema.parse(DEMO_FIXED_LAYOUT);
  const built = renderBankFile(layout, ctx, rows);
  it('pads, upper-cases and totals in the header and trailer', () => {
    if (!built.ok) throw new Error('refused');
    const lines = built.text.split('\n');
    expect(lines[0]).toBe('H9000012345678   20260831000007');
    expect(lines[1]).toBe(
      'D000001SAL2608-0001    ASHA RAO                      5000100000101     DEMO0000002000000004567890SALARY AUGUST 2026  ',
    );
    expect(lines[3]).toBe('T000002000000000004567990');
    expect(lines.every((l) => l === '' || l.length === lines[1]!.length || l.length < 40)).toBe(
      true,
    );
    expect(built.total).toBe(4_567_990n);
  });
  it('refuses a name wider than its column', () => {
    const refused = renderBankFile(layout, ctx, [{ ...rows[0]!, beneficiaryName: 'X'.repeat(31) }]);
    expect(refused).toMatchObject({
      ok: false,
      problems: [{ code: 'TOO_LONG', field: 'beneficiaryName' }],
    });
  });
});

describe('the bank answer', () => {
  it('reads a delimited response through its layout', () => {
    const text =
      'Ref,Status,Reason,Date,Bank ref\r\n' +
      'SAL2608-0001,SUCCESS,,31/08/2026,UTR1\r\n' +
      'SAL2608-0002,returned,"Account closed, see branch",01/09/2026,\r\n';
    const { rows: parsed, problems } = parseResponse(DEMO_DELIMITED_LAYOUT.response!, text);
    expect(problems).toEqual([]);
    expect(parsed.map((r) => [r.reference, r.status, r.reason, r.date])).toEqual([
      ['SAL2608-0001', 'paid', null, '2026-08-31'],
      ['SAL2608-0002', 'returned', 'Account closed, see branch', '2026-09-01'],
    ]);
  });
  it('reads a fixed width response and lists lines it cannot read', () => {
    const line = (ref: string, status: string, date: string, reason: string) =>
      ref.padEnd(16) + status.padEnd(8) + date + reason.padEnd(30);
    const text = [
      line('SAL2608-0001', 'OK', '20260831', ''),
      line('SAL2608-0002', 'REJ', '20260831', 'INVALID ACCOUNT'),
      line('SAL2608-0003', 'MAYBE', '20260831', ''),
      line('', 'OK', '20260831', ''),
      line('SAL2608-0004', 'OK', '31082026', ''),
    ].join('\n');
    const { rows: parsed, problems } = parseResponse(DEMO_FIXED_LAYOUT.response!, text);
    expect(parsed.map((r) => [r.reference, r.status, r.reason])).toEqual([
      ['SAL2608-0001', 'paid', null],
      ['SAL2608-0002', 'failed', 'INVALID ACCOUNT'],
    ]);
    expect(problems.map((p) => [p.line, p.code])).toEqual([
      [3, 'UNKNOWN_STATUS'],
      [4, 'MISSING_REFERENCE'],
      [5, 'BAD_DATE'],
    ]);
  });
  it('splits quoted cells', () => {
    expect(splitDelimited('a,"b,""c""",d\nx,y,z', ',')).toEqual([
      ['a', 'b,"c"', 'd'],
      ['x', 'y', 'z'],
    ]);
  });
});
