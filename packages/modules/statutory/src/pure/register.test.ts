import { describe, expect, it } from 'vitest';
import { layoutTable, registerTemplateSchema, validateTemplate } from './register';
import { DEMO_REGISTERS } from '../demo-layouts';

describe('register templates', () => {
  it('are valid data, one generic format of each kind, marked unverified in words', () => {
    expect(DEMO_REGISTERS.map((r) => r.template.kind).sort()).toEqual([
      'attendance',
      'deductions',
      'leave',
      'overtime',
      'wage',
    ]);
    for (const r of DEMO_REGISTERS) {
      expect(registerTemplateSchema.parse(r.template)).toBeTruthy();
      expect(validateTemplate(r.template)).toEqual([]);
      expect(r.template.source.toLowerCase()).toContain('unverified');
    }
  });

  it('refuse a column the kind has no source for, and a total on a column that is absent', () => {
    const wage = DEMO_REGISTERS[0]!.template;
    expect(
      validateTemplate({
        ...wage,
        columns: [...wage.columns, { source: 'nonsense', heading: 'x' }],
      }),
    ).toContain('unknown source nonsense');
    expect(
      validateTemplate({ ...wage, totals: ['pf_employee', 'tds_missing'] }).some((m) =>
        m.includes('tds_missing'),
      ),
    ).toBe(true);
  });

  it('lays rows out by the template and totals the columns it asks for', () => {
    const wage = DEMO_REGISTERS[0]!.template;
    const table = layoutTable(wage, 'Demo · August 2026', [
      { employee_code: 'E1', name: 'Anil', gross: 4500000n, net: 4000000n, deductions: 500000n },
      { employee_code: 'E2', name: 'Bhavna', gross: 5500000n, net: 5000000n, deductions: 500000n },
    ]);
    expect(table.headings[0]).toBe('Sl');
    expect(table.rows.map((r) => r[0])).toEqual([1, 2]);
    const gross = wage.columns.findIndex((c) => c.source === 'gross');
    expect(table.totals![gross]).toBe(10000000n);
    expect(table.totals![0]).toBe('Total');
    expect(table.money[gross]).toBe(true);
  });

  it('expands the days of the muster', () => {
    const muster = DEMO_REGISTERS[1]!.template;
    const table = layoutTable(
      muster,
      'x',
      [{ employee_code: 'E1', name: 'A', day_1: 'P', day_2: 'A', present: 1, absent: 1 }],
      ['1', '2'],
    );
    expect(table.headings).toEqual([
      'Sl',
      'Code',
      'Name',
      '1',
      '2',
      'Present',
      'Absent',
      'Leave',
      'Holidays',
      'Weekly off',
    ]);
    expect(table.rows[0]!.slice(3, 5)).toEqual(['P', 'A']);
  });
});
