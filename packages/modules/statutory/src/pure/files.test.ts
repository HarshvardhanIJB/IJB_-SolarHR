import { describe, expect, it } from 'vitest';
import { LAYOUT_FORMAT, layoutSchema, validateLayout, type LayoutDefinition } from './layout';
import { buildMembers, totalsOf } from './members';
import { expectedFile, parseText, renderFile, validateRows, validateText } from './file';
import { TEAM } from './fixtures';
import {
  DEMO_ESI_SHEET,
  DEMO_LWF_STATEMENT,
  DEMO_PF_ECR,
  DEMO_PT_STATEMENT,
} from '../demo-layouts';

const build = () => {
  const built = buildMembers({
    kind: 'pf',
    stateCode: null,
    periodTo: '2026-08-31',
    people: TEAM,
    edliCeiling: 1500000n,
    hasUan: new Set(TEAM.map((p) => p.personId)),
    hasEsic: new Set(),
  });
  return { ...built, totals: totalsOf('pf', built.members, [{ adminCharges: 22500n }]) };
};
const ids = new Map(
  TEAM.map((p, i): [string, { uan: string | null; esic: string | null }] => [
    p.personId,
    { uan: `10025100000${i + 1}`, esic: null },
  ]),
);

describe('the demo layouts', () => {
  it('are valid, unverified structure of the right kind', () => {
    for (const layout of [DEMO_PF_ECR, DEMO_ESI_SHEET, DEMO_PT_STATEMENT, DEMO_LWF_STATEMENT]) {
      expect(layoutSchema.parse(layout)).toBeTruthy();
      expect(validateLayout(layout)).toEqual([]);
      expect(layout.source.toLowerCase()).toContain('unverified');
    }
  });

  it('refuse a layout with a missing, duplicate or unknown field', () => {
    const without: LayoutDefinition = { ...DEMO_PF_ECR, columns: DEMO_PF_ECR.columns.slice(1) };
    expect(validateLayout(without)).toContainEqual({ code: 'MISSING_FIELD', field: 'uan' });
    const dup: LayoutDefinition = {
      ...DEMO_PF_ECR,
      columns: [...DEMO_PF_ECR.columns, DEMO_PF_ECR.columns[0]!],
    };
    expect(validateLayout(dup).map((i) => i.code)).toContain('DUPLICATE_FIELD');
    const unknown: LayoutDefinition = {
      ...DEMO_PF_ECR,
      columns: [...DEMO_PF_ECR.columns, { ...DEMO_PF_ECR.columns[0]!, field: 'nonsense' }],
    };
    expect(validateLayout(unknown)).toContainEqual({ code: 'UNKNOWN_FIELD', field: 'nonsense' });
    expect(layoutSchema.safeParse({ ...DEMO_PF_ECR, format: 'other' }).success).toBe(false);
    expect(LAYOUT_FORMAT).toBe('solarhr.statutory-layout/1');
  });
});

describe('the ECR text file', () => {
  const { members, totals } = build();
  const rendered = renderFile({ layout: DEMO_PF_ECR, kind: 'pf', members, ids, totals });
  if (!rendered.ok) throw new Error('not rendered');
  const text = rendered.file.text!;
  const expected = expectedFile(DEMO_PF_ECR, members, totals);

  it('renders one line per member with eleven separated fields and passes the check', () => {
    const lines = text.split('\r\n').filter(Boolean);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(
      '100251000001#~#Anil Demo-Stat#~#45000#~#15000#~#15000#~#15000#~#1800#~#1250#~#550#~#1#~#0',
    );
    expect(validateText(DEMO_PF_ECR, text, expected)).toEqual([]);
  });

  it('has totals that equal the filing’s own, to the rupee', () => {
    expect(rendered.file.totals['epf_contribution']).toBe(totals.pfEmployee);
    expect(rendered.file.totals['epf_eps_diff']).toBe(totals.pfEmployerEpf);
    expect(rendered.file.totals['eps_contribution']).toBe(totals.pfEps);
    expect(expected.totals['epf_contribution']).toBe(540000n);
  });

  it('is refused when a field is short, a separator is missing, a digit is wrong or a total is off', () => {
    const lines = text.split('\r\n').filter(Boolean);
    const codes = (changed: string[]) =>
      validateText(DEMO_PF_ECR, `${changed.join('\r\n')}\r\n`, expected).map((p) => p.code);
    expect(codes([lines[0]!.replace('#~#45000', ''), lines[1]!, lines[2]!])).toContain(
      'FIELD_COUNT',
    );
    expect(
      codes([lines[0]!.replace('100251000001', '10025100001'), lines[1]!, lines[2]!]),
    ).toContain('WRONG_LENGTH');
    expect(
      codes([lines[0]!.replace('100251000001', '10025100000A'), lines[1]!, lines[2]!]),
    ).toContain('NOT_DIGITS');
    expect(codes([lines[0]!.replace('#~#1800#~#', '#~#18.5#~#'), lines[1]!, lines[2]!])).toContain(
      'BAD_AMOUNT',
    );
    expect(codes([lines[0]!.replace('#~#1800#~#', '#~#1900#~#'), lines[1]!, lines[2]!])).toContain(
      'TOTAL_MISMATCH',
    );
    expect(codes([lines[0]!, lines[1]!])).toContain('COUNT_MISMATCH');
    expect(codes([lines[0]!.replace('Anil', 'A#~#nil'), lines[1]!, lines[2]!])).toContain(
      'FIELD_COUNT',
    );
    expect(
      validateText(DEMO_PF_ECR, text.replace(/\r\n/g, '\n'), expected).map((p) => p.code),
    ).toEqual(['LINE_ENDING']);
    expect(parseText(DEMO_PF_ECR, 'a#~#b')).toBeNull();
  });

  it('refuses to round a contribution with paise and a name that is too long', () => {
    const odd = { ...members[0]!, amounts: { ...members[0]!.amounts, pfEmployee: 180050n } };
    const bad = renderFile({ layout: DEMO_PF_ECR, kind: 'pf', members: [odd], ids, totals });
    expect(bad.ok).toBe(false);
    if (!bad.ok)
      expect(bad.problems[0]).toMatchObject({
        code: 'FRACTIONAL_AMOUNT',
        field: 'epf_contribution',
      });
    const long = { ...members[0]!, name: 'N'.repeat(90) };
    const ok = renderFile({ layout: DEMO_PF_ECR, kind: 'pf', members: [long], ids, totals });
    expect(ok.ok).toBe(true);
    if (ok.ok)
      expect(
        validateText(DEMO_PF_ECR, ok.file.text!, expectedFile(DEMO_PF_ECR, [long], totals)).map(
          (p) => p.code,
        ),
      ).toContain('TOO_LONG');
  });

  it('writes whole rupees from wages by the layout’s own rounding rule', () => {
    const wages = {
      ...members[0]!,
      wages: { ...members[0]!.wages, gross: 4500049n, epf: 1500050n },
    };
    const r = renderFile({ layout: DEMO_PF_ECR, kind: 'pf', members: [wages], ids, totals });
    if (!r.ok) throw new Error('no');
    expect(r.file.rows[0]!.slice(2, 4)).toEqual(['45000', '15001']);
  });
});

describe('state statements', () => {
  it('check cell by cell, including the control sheet', () => {
    const built = buildMembers({
      kind: 'pt',
      stateCode: 'MH',
      periodTo: '2026-08-31',
      people: TEAM,
      edliCeiling: null,
      hasUan: new Set(),
      hasEsic: new Set(),
    });
    const totals = totalsOf('pt', built.members);
    const r = renderFile({
      layout: DEMO_PT_STATEMENT,
      kind: 'pt',
      members: built.members,
      ids: new Map(),
      totals,
    });
    if (!r.ok) throw new Error('no');
    const expected = expectedFile(DEMO_PT_STATEMENT, built.members, totals);
    expect(r.file.rows[0]).toEqual(['E001', 'Anil Demo-Stat', '45000.00', '200.00']);
    expect(r.file.summary).toEqual({
      members: '3',
      total_wages: '135000.00',
      total_contribution: '600.00',
    });
    expect(
      validateRows(DEMO_PT_STATEMENT, r.file.rows, expected, {
        header: r.file.header,
        summary: r.file.summary,
      }),
    ).toEqual([]);
    const bad = validateRows(DEMO_PT_STATEMENT, r.file.rows, expected, {
      header: ['x'],
      summary: { ...r.file.summary, members: '4' },
    });
    expect(bad.map((p) => p.code).sort()).toEqual(['HEADER_MISMATCH', 'SUMMARY_MISMATCH']);
  });
});
