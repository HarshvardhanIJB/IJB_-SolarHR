/**
 * Date boundaries around every seeded change, scope overrides (state over country) and regime
 * switches (old Act / new Code). Data consistency checks, not legal truth.
 */
import { describe, expect, it } from 'vitest';
import { RulesError } from '../../errors';
import { formatRupees } from '../../values';
import { rational } from '../../rational';
import type { RuleVersion } from '../../model';
import { SEEDED_STATES, seed, statutoryBook } from '../index';
import { prov } from '../provenance';
import { IN, rs, runComponents, runFormula, st } from './helpers';

const book = statutoryBook();
const MH = st('MH');

const id = (pack: string, date: string, scope = MH) =>
  book.resolve(pack, { date, scope }).versionId;
const ceiling = (date: string) =>
  formatRupees(rational(book.resolve('pf', { date, scope: MH }).money('wage_ceiling')));
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof RulesError ? e.code : 'other';
  }
  return 'none';
};

describe('date boundaries of seeded changes', () => {
  it('pf: seeded history starts 1 Apr 2025; ₹15,000 → S.O. 2702(E) on 29 May 2026 → ₹25,000 on 17 Sep 2026', () => {
    expect(code(() => book.resolve('pf', { date: '2025-03-31', scope: MH }))).toBe('NO_RULE');
    expect(id('pf', '2025-04-01')).toBe('pf.IN.2025-04-01');
    expect(id('pf', '2026-05-28')).toBe('pf.IN.2025-04-01');
    expect(id('pf', '2026-05-29')).toBe('pf.IN.2026-05-29');
    expect([ceiling('2026-09-16'), ceiling('2026-09-17')]).toEqual(['₹15,000.00', '₹25,000.00']);
  });

  it('pf: September 2026 splits into 1–16 (₹15,000) and 17–30 (₹25,000) for apportioning', () => {
    const segments = book.resolvePeriod('pf', { from: '2026-09-01', to: '2026-09-30', scope: MH });
    expect(segments.map((s) => [s.from, s.to, s.days, s.resolution?.versionId])).toEqual([
      ['2026-09-01', '2026-09-16', 16, 'pf.IN.2026-05-29'],
      ['2026-09-17', '2026-09-30', 14, 'pf.IN.2026-09-17'],
    ]);
  });

  it('esi: ESI Act values to 7 May 2026, SS (Central) Rules 2026 from 8 May 2026', () => {
    expect(id('esi', '2026-05-07')).toBe('esi.IN.2025-04-01');
    expect(id('esi', '2026-05-08')).toBe('esi.IN.2026-05-08');
  });

  it('professional_tax: Karnataka February ₹200 before 1 Apr 2025, ₹300 after', () => {
    const ka = (date: string) =>
      runFormula(book, 'professional_tax', 'amount', date, st('KA'), {
        basis_amount: rs(30000),
        is_woman: false,
        exempt: false,
      });
    expect(id('professional_tax', '2025-03-31', st('KA'))).toBe(
      'professional_tax.IN-KA.2024-04-01',
    );
    expect(id('professional_tax', '2025-04-01', st('KA'))).toBe(
      'professional_tax.IN-KA.2025-04-01',
    );
    expect(ka('2025-02-15')).toBe('₹200.00');
    expect(ka('2026-02-15')).toBe('₹300.00');
    expect(ka('2026-03-15')).toBe('₹200.00');
    expect(
      runFormula(book, 'professional_tax', 'amount', '2026-02-15', st('KA'), {
        basis_amount: rs(24999),
        is_woman: false,
        exempt: false,
      }),
    ).toBe('₹0.00');
  });

  it('income_tax: 1961 Act to 31 Mar 2026, 2025 Act from 1 Apr 2026; nothing seeded after 31 Mar 2027', () => {
    const law = (date: string) => book.resolve('income_tax', { date, scope: MH }).text('law');
    expect([law('2026-03-31'), law('2026-04-01')]).toEqual(['it_act_1961', 'it_act_2025']);
    expect(
      book.resolve('income_tax', { date: '2026-03-31', scope: MH }).text('salary_tds_section'),
    ).toBe('192');
    expect(
      book.resolve('income_tax', { date: '2026-04-01', scope: MH }).text('salary_tds_section'),
    ).toBe('392');
    expect(id('income_tax', '2027-03-31')).toBe('income_tax.IN.2026-04-01');
    expect(code(() => book.resolve('income_tax', { date: '2027-04-01', scope: MH }))).toBe(
      'NO_RULE',
    );
  });

  it('tds_calendar: forms switch with the period (March 2026 still Form 16 / 24Q)', () => {
    const form = (date: string) =>
      book.resolve('tds_calendar', { date, scope: IN }).text('annual_certificate_form');
    expect([form('2026-03-31'), form('2026-04-01')]).toEqual(['Form 16', 'Form 130']);
  });

  it('minimum_wage: the only seeded order (Delhi) ends 30 Sep 2023; nothing resolves today', () => {
    expect(id('minimum_wage', '2023-09-30', st('DL'))).toBe('minimum_wage.IN-DL.2023-04-01');
    expect(code(() => book.resolve('minimum_wage', { date: '2023-10-01', scope: st('DL') }))).toBe(
      'NO_RULE',
    );
    for (const s of SEEDED_STATES)
      expect(
        code(() => book.resolve('minimum_wage', { date: '2026-11-19', scope: st(s) })),
        s,
      ).toBe('NO_RULE');
  });

  it.each(['wages_definition', 'bonus', 'gratuity', 'wage_payment'])(
    '%s: old Act to 20 Nov 2025, new Code from 21 Nov 2025 (country and every seeded state)',
    (pack) => {
      for (const scope of [IN, ...SEEDED_STATES.map(st)]) {
        expect(book.resolve(pack, { date: '2025-11-20', scope }).regime).toBe('old_act');
        expect(book.resolve(pack, { date: '2025-11-21', scope }).regime).toBe('new_code');
      }
    },
  );

  it('wage_payment: final settlement on resignation only from 21 Nov 2025', () => {
    const r = (date: string) =>
      book.resolve('wage_payment', { date, scope: MH }).boolean('final_settlement_on_resignation');
    expect([r('2025-11-20'), r('2025-11-21')]).toEqual([false, true]);
  });

  it('gratuity: fixed-term minimum service 5 years → 1 year at the Code switch', () => {
    const r = (date: string) =>
      book.resolve('gratuity', { date, scope: MH }).count('fixed_term_minimum_service_years');
    expect([r('2025-11-20'), r('2025-11-21')].map((x) => x.n)).toEqual([5n, 1n]);
  });
});

describe('scope: state values override country values', () => {
  it('holiday_work: Karnataka (10 holidays) overrides the country default (3); others use the country', () => {
    const r = (scope: ReturnType<typeof st>) =>
      book.resolve('holiday_work', { date: '2026-01-15', scope });
    expect(r(st('KA')).versionId).toBe('holiday_work.IN-KA.2025-04-01');
    expect(r(st('KA')).count('min_paid_holidays').n).toBe(10n);
    expect(r(MH).versionId).toBe('holiday_work.IN.2025-04-01');
    expect(r(MH).count('min_paid_holidays').n).toBe(3n);
  });

  it('regime selectors: a state selector overrides the country selector', () => {
    const r = book.resolve('working_hours', { date: '2026-01-15', scope: MH });
    expect(r.versionIds).toEqual([
      'working_hours.IN-MH.old_act.2025-04-01',
      'working_hours:regime.IN-MH.2025-04-01',
    ]);
  });

  it('state-only packs block an unseeded state instead of falling back to a country value', () => {
    const UP = st('UP');
    for (const pack of [
      'professional_tax',
      'lwf',
      'minimum_wage',
      'working_hours',
      'leave_statutory',
    ])
      expect(
        code(() => book.resolve(pack, { date: '2026-01-15', scope: UP })),
        pack,
      ).toBe('NO_RULE');
    // Country packs still resolve for it.
    expect(book.resolve('pf', { date: '2026-01-15', scope: UP }).versionId).toBe(
      'pf.IN.2025-04-01',
    );
  });

  it('a state version overrides the country version of the same pack (simulated MH PF correction)', () => {
    const draft = {
      ...book.version('pf.IN.2026-09-17'),
      id: 'pf.IN-MH.sim',
      scope: MH,
      status: 'draft',
    } satisfies RuleVersion;
    const sim = book.withDrafts([draft]);
    expect(sim.resolve('pf', { date: '2026-10-01', scope: MH }).versionId).toBe('pf.IN-MH.sim');
    expect(sim.resolve('pf', { date: '2026-10-01', scope: st('KA') }).versionId).toBe(
      'pf.IN.2026-09-17',
    );
  });
});

describe('regime switch: flipping one state’s selector changes only that state', () => {
  const mhToCode = seed({
    packKey: 'working_hours:regime',
    scope: MH,
    effectiveFrom: '2026-04-01',
    changeNote: 'Simulated: Maharashtra moves to the OSH Code.',
    fields: {
      regime: [{ kind: 'text', value: 'new_code' }, prov('assumed', ['catalogue'], 'test')],
    },
  }).version;
  const leaveToCode = {
    ...mhToCode,
    id: 'leave.sim',
    packKey: 'leave_statutory:regime',
    status: 'draft',
  } satisfies RuleVersion;
  const sim = book.withDrafts([{ ...mhToCode, status: 'draft' }, leaveToCode]);

  it('MH working hours: 9 h (S&E Act) before, 8 h (OSH Code country version) after', () => {
    const daily = (date: string, scope = MH) =>
      sim.resolve('working_hours', { date, scope }).count('daily_hours').n;
    expect([daily('2026-03-31'), daily('2026-04-01')]).toEqual([9n, 8n]);
    expect(daily('2026-04-01', st('KA'))).toBe(9n);
    expect(sim.resolve('working_hours', { date: '2026-04-01', scope: MH }).versionId).toBe(
      'working_hours.IN.new_code.2025-11-21',
    );
  });

  it('MH leave: 200 days worked earns nothing under the S&E Act (240-day rule) but 10 days under the Code (180)', () => {
    const el = (date: string) =>
      runFormula(sim, 'leave_statutory', 'annual_earned_leave', date, MH, {
        days_worked: 200,
        months_of_service: 12,
      });
    expect([el('2026-03-31'), el('2026-04-01')]).toEqual(['0', '10']);
  });

  it('wage bases switch with the wages_definition selector on 21 Nov 2025', () => {
    const inputs = {
      basic: rs(12000),
      da: 0n,
      retaining_allowance: 0n,
      hra: rs(18000),
      conveyance: rs(10000),
      overtime: 0n,
      commission: 0n,
      statutory_bonus: 0n,
      employer_contributions: 0n,
      special_expenses: 0n,
      other_excluded: 0n,
      other_allowances: 0n,
    };
    const pf = (date: string) =>
      runComponents(book, 'wages_definition', 'bases', date, MH, inputs)['pf_wage'];
    expect([pf('2025-11-20'), pf('2025-11-21')]).toEqual(['₹12,000.00', '₹20,000.00']);
  });
});

describe('after_exit_payments (WP-39): the seeded pack at its one boundary', () => {
  const at = (date: string) => book.resolve('after_exit_payments', { date, scope: IN });
  it('1961 Act values to 31 Mar 2026, the 2025 Act version from 1 Apr 2026 (section left blank)', () => {
    expect(code(() => at('2025-03-31'))).toBe('NO_RULE');
    expect(at('2025-04-01').versionId).toBe(at('2026-03-31').versionId);
    expect(at('2026-03-31').versionId).not.toBe(at('2026-04-01').versionId);
    expect(at('2026-04-01').versionId).toBe(at('2027-01-28').versionId);
    expect(at('2026-03-31').text('missing_pan_section')).toBe('206AA');
    expect(at('2026-04-01').text('missing_pan_section')).toBe('');
    for (const date of ['2026-03-31', '2026-04-01']) {
      const r = at(date);
      // Demo values: no levy on a payment after leaving, 20 % with no PAN (all to be confirmed).
      expect(
        ['pf_applies', 'esi_applies', 'professional_tax_applies', 'lwf_applies'].map((f) =>
          r.boolean(f),
        ),
      ).toEqual([false, false, false, false]);
      const rate = r.field('missing_pan_rate');
      expect(rate.kind === 'rate' ? rate.percent : null).toBe('20');
    }
  });
});
