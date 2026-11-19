/**
 * WP-35 salary fields of `income_tax` and the new `tds_calendar` form fields: load, provenance,
 * round trip, date boundaries around 1 Apr 2026, and worked examples. WORKED EXAMPLES ARE
 * CONSISTENCY CHECKS OF THE SEEDED DATA, NOT LEGAL TRUTH (every value is unverified). Invented
 * people and amounts only.
 */
import { describe, expect, it } from 'vitest';
import { parseVersion, serializeVersion } from '../../serialize';
import { DEDUCTION_HEADS, SALARY_TAX_FIELDS } from '../income-tax-salary';
import { STATUTORY_PROVENANCE, STATUTORY_SEEDS, statutoryBook } from '../index';
import { IN, rs, runComponents, runFormula, st } from './helpers';

const book = statutoryBook();
const MH = st('MH');
const Y25 = '2025-10-15';
const Y26 = '2026-10-15';
const taxSeeds = STATUTORY_SEEDS.filter((s) => s.version.packKey === 'income_tax');

describe('income_tax salary fields: load and provenance', () => {
  it('every income_tax version carries every WP-35 field, unverified, with provenance', () => {
    expect(taxSeeds).toHaveLength(2);
    for (const s of taxSeeds) {
      expect(s.version.verified).toBe(false);
      for (const f of SALARY_TAX_FIELDS) {
        expect(s.version.values[f.name], `${s.version.id}.${f.name}`).toBeDefined();
        const p = STATUTORY_PROVENANCE[s.version.id]?.[f.name];
        expect(p, `${s.version.id}.${f.name}`).toBeDefined();
        expect(['assumed', 'secondary_only', 'primary_confirmed']).toContain(p?.confidence);
        expect(p?.review.length).toBeGreaterThan(5);
      }
    }
  });

  it('deduction heads, their sections and the pack variables agree', () => {
    const spec = book.pack('income_tax').fields.find((f) => f.name === 'deductions');
    const claims = spec?.kind === 'components' ? spec.variables.map((v) => v.name) : [];
    expect(claims.filter((n) => n.startsWith('claim_'))).toEqual(
      DEDUCTION_HEADS.map((h) => `claim_${h}`),
    );
    for (const date of [Y25, Y26]) {
      const sections = book.resolve('income_tax', { date, scope: IN }).lookup('deduction_sections');
      expect(sections.rows.map((r) => r.keys[0]).sort()).toEqual([...DEDUCTION_HEADS].sort());
    }
  });

  it('round-trips each income_tax and tds_calendar version through JSON', () => {
    for (const s of STATUTORY_SEEDS.filter((x) =>
      ['income_tax', 'tds_calendar'].includes(x.version.packKey),
    ))
      expect(parseVersion(serializeVersion(s.version))).toEqual(s.version);
  });
});

describe('date boundaries around 1 April 2026', () => {
  const r = (date: string) => book.resolve('income_tax', { date, scope: MH });
  it('tax year dates follow the version (payment date decides)', () => {
    expect([r('2026-03-31').date('tax_year_start'), r('2026-03-31').date('tax_year_end')]).toEqual([
      '2025-04-01',
      '2026-03-31',
    ]);
    expect([r('2026-04-01').date('tax_year_start'), r('2026-04-01').date('tax_year_end')]).toEqual([
      '2026-04-01',
      '2027-03-31',
    ]);
  });
  it('section references switch from the 1961 Act to the 2025 Act', () => {
    expect(r('2026-03-31').text('hra_section')).toBe('10(13A), Rule 2A');
    expect(r('2026-04-01').text('hra_section')).toBe('Schedule III Sl. No. 11 (s.11)');
    expect(r('2026-03-31').text('standard_deduction_section')).toBe('16(ia)');
    expect(r('2026-04-01').text('standard_deduction_section')).toBe('19(1) Table Sl. No. 2');
    expect(r('2026-04-01').text('arrears_relief_section')).toBe('157');
  });
  it('declaration and previous-employer forms: 1961 names, 2025 names left blank for the CA', () => {
    const f = (date: string) => book.resolve('tds_calendar', { date, scope: IN });
    expect(f('2026-03-31').text('declaration_form')).toBe('Form 12BB');
    expect(f('2026-03-31').text('previous_employer_form')).toBe('Form 12B');
    expect(f('2026-04-01').text('declaration_form')).toBe('');
  });
  it('HRA city list: Bengaluru is a 50 % city only from 1 Apr 2026', () => {
    const hra = (date: string) =>
      runComponents(book, 'income_tax', 'hra_exemption', date, MH, {
        tax_regime: 'old',
        hra_received: rs(300000),
        basic_salary: rs(600000),
        rent_paid: rs(400000),
        city: 'bengaluru',
      });
    // Limbs: 3,00,000; 4,00,000 − 60,000 = 3,40,000; 40 % / 50 % of 6,00,000.
    expect(hra('2026-03-31')).toMatchObject({ exemption: '₹2,40,000.00' });
    expect(hra('2026-04-01')).toMatchObject({ exemption: '₹3,00,000.00' });
  });
});

describe('worked examples (consistency checks of the seeded data)', () => {
  it('hra_exemption: nil in the new regime, nil without rent', () => {
    const base = {
      hra_received: rs(240000),
      basic_salary: rs(600000),
      rent_paid: rs(300000),
      city: 'mumbai',
    };
    expect(
      runComponents(book, 'income_tax', 'hra_exemption', Y26, MH, { ...base, tax_regime: 'new' }),
    ).toMatchObject({ exemption: '₹0.00' });
    expect(
      runComponents(book, 'income_tax', 'hra_exemption', Y26, MH, {
        ...base,
        tax_regime: 'old',
        rent_paid: 0n,
      }),
    ).toMatchObject({ exemption: '₹0.00' });
    // min(2,40,000; 3,00,000 − 60,000 = 2,40,000; 50 % = 3,00,000) = 2,40,000.
    expect(
      runComponents(book, 'income_tax', 'hra_exemption', Y26, MH, { ...base, tax_regime: 'old' }),
    ).toMatchObject({ limb_rent_excess: '₹2,40,000.00', exemption: '₹2,40,000.00' });
  });

  it('allowance_exemptions: two children at most, per month, old regime only', () => {
    const v = {
      tax_regime: 'old',
      education_allowance: rs(80000),
      hostel_allowance: rs(250000),
      children: 3,
      months: 12,
    };
    // 2026-27: 3,000 × 2 × 12 = 72,000; 9,000 × 2 × 12 = 2,16,000.
    expect(runComponents(book, 'income_tax', 'allowance_exemptions', Y26, MH, v)).toMatchObject({
      education_exempt: '₹72,000.00',
      hostel_exempt: '₹2,16,000.00',
      total: '₹2,88,000.00',
    });
    // 2025-26: 100 × 2 × 12 = 2,400; 300 × 2 × 12 = 7,200.
    expect(runComponents(book, 'income_tax', 'allowance_exemptions', Y25, MH, v)).toMatchObject({
      total: '₹9,600.00',
    });
    expect(
      runComponents(book, 'income_tax', 'allowance_exemptions', Y26, MH, {
        ...v,
        tax_regime: 'new',
      }),
    ).toMatchObject({ total: '₹0.00' });
  });

  it('motor_car_perquisite: monthly values by engine band and who pays, plus driver', () => {
    const v = {
      cost_bearer: 'employer',
      engine_band: 'up_to_1600cc',
      with_driver: true,
      months: 12,
    };
    expect(runComponents(book, 'income_tax', 'motor_car_perquisite', Y26, MH, v)).toMatchObject({
      value: '₹96,000.00',
    });
    expect(runComponents(book, 'income_tax', 'motor_car_perquisite', Y25, MH, v)).toMatchObject({
      value: '₹32,400.00',
    });
  });

  it('salary_income: professional tax only in the old regime', () => {
    const v = {
      gross_salary: rs(1000000),
      perquisites: rs(50000),
      previous_employer_salary: rs(200000),
      hra_exemption: rs(100000),
      allowance_exemption: rs(10000),
      professional_tax: rs(2500),
    };
    expect(
      runComponents(book, 'income_tax', 'salary_income', Y26, MH, { ...v, tax_regime: 'old' }),
    ).toMatchObject({ net_salary: '₹11,37,500.00' });
    expect(
      runComponents(book, 'income_tax', 'salary_income', Y26, MH, { ...v, tax_regime: 'new' }),
    ).toMatchObject({ pt_allowed: '₹0.00', net_salary: '₹11,40,000.00' });
  });

  it('house_property: interest and loss set-off limited, none in the new regime', () => {
    const v = { self_occupied_interest: rs(300000), let_out_income: rs(-50000) };
    const old = runComponents(book, 'income_tax', 'house_property', Y26, MH, {
      ...v,
      tax_regime: 'old',
    });
    expect(old.interest_allowed).toBe('₹2,00,000.00');
    expect(old.income).toBe(
      runComponents(book, 'income_tax', 'house_property', Y26, MH, {
        tax_regime: 'old',
        self_occupied_interest: 0n,
        let_out_income: rs(-200000),
      }).income,
    );
    expect(
      runComponents(book, 'income_tax', 'house_property', Y26, MH, { ...v, tax_regime: 'new' }),
    ).toMatchObject({ interest_allowed: '₹0.00', income: '₹0.00' });
  });

  it('deductions: per-head and combined limits; the new regime keeps only employer NPS', () => {
    const v = {
      age_band: 'below_60',
      parents_senior: true,
      basic_salary: rs(600000),
      claim_investments: rs(100000),
      claim_pension_fund: rs(80000),
      claim_nps_employee: 0n,
      claim_nps_additional: rs(60000),
      claim_nps_employer: rs(100000),
      claim_health_self: rs(30000),
      claim_health_parents: rs(60000),
      claim_education_loan_interest: 0n,
      claim_donations: 0n,
      claim_deposit_interest: rs(15000),
    };
    // Combined 1,50,000 (1,00,000 + 50,000); NPS extra 50,000; employer 10 % × 6,00,000 = 60,000;
    // health 25,000; parents (senior) 50,000; deposits 10,000 → 3,45,000.
    expect(
      runComponents(book, 'income_tax', 'deductions', Y26, MH, { ...v, tax_regime: 'old' }),
    ).toMatchObject({
      allowed_investments: '₹1,00,000.00',
      allowed_pension_fund: '₹50,000.00',
      allowed_nps_additional: '₹50,000.00',
      allowed_nps_employer: '₹60,000.00',
      allowed_health_self: '₹25,000.00',
      allowed_health_parents: '₹50,000.00',
      allowed_deposit_interest: '₹10,000.00',
      total: '₹3,45,000.00',
    });
    // New: employer NPS min(1,00,000, 14 % × 6,00,000 = 84,000) only.
    expect(
      runComponents(book, 'income_tax', 'deductions', Y26, MH, { ...v, tax_regime: 'new' }),
    ).toMatchObject({ allowed_nps_employer: '₹84,000.00', total: '₹84,000.00' });
  });

  it('tds_period_rounding: nearest rupee, halves away from zero', () => {
    expect(
      runFormula(book, 'income_tax', 'tds_period_rounding', Y26, MH, { amount: 123450n }),
    ).toBe('₹1,235.00');
    expect(
      runFormula(book, 'income_tax', 'tds_period_rounding', Y25, MH, { amount: 123449n }),
    ).toBe('₹1,234.00');
  });
});
