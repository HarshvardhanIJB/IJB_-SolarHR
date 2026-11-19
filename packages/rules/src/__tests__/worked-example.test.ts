/**
 * Worked example: an INVENTED salary structure (see fixtures/invented.ts) resolved for two dates
 * either side of an invented rule change (demo_fund changes on 2026-04-01), with explain output,
 * pins, a pin diff and replay. None of the figures is a real statutory value.
 */
import { describe, expect, it } from 'vitest';
import {
  RuleBook,
  compileComponents,
  diffPins,
  evaluateComponents,
  formatExplain,
  formatValue,
  type ComponentsResult,
  type Pin,
  type Scope,
} from '../index';
import { ALL_PACKS, ALL_VERSIONS, fundV2, money, version } from '../fixtures/invented';

const KA: Scope = { country: 'IN', state: 'KA' };
const MH: Scope = { country: 'IN', state: 'MH' };

function runPayroll(
  book: RuleBook,
  date: string,
  scope: Scope,
): { result: ComponentsResult; pin: Pin } {
  const session = book.session();
  const structure = session.resolve('demo_salary', { date, scope }).components('components');
  const spec = book.pack('demo_salary').fields[0];
  const variables = spec?.kind === 'components' ? spec.variables : [];
  const compiled = compileComponents(structure.components, book.formulaEnv(variables));
  const result = evaluateComponents(compiled, {
    date,
    variables: { ctc_monthly: 6_000_000n, city_tier: 'X' }, // ₹60,000 a month
    rules: session.rules({ date, scope }),
  });
  return { result, pin: session.pin() };
}

const payslip = (result: ComponentsResult) =>
  result.explain.map((c) => `${c.label ?? c.name}: ${formatValue(c.value)}`);

describe('worked example: invented salary structure across a rule change', () => {
  const book = RuleBook.create({ packs: ALL_PACKS, versions: ALL_VERSIONS });

  it('March (old fund rule) and April (new fund rule) give the expected payslips', () => {
    const march = runPayroll(book, '2026-03-15', KA);
    const april = runPayroll(book, '2026-04-15', KA);
    expect(payslip(march.result)).toEqual([
      'Basic: ₹24,000.00',
      'House rent allowance: ₹12,000.00',
      'Fund wage: ₹14,000.00',
      'Employer fund contribution: ₹1,540.00',
      'Special allowance: ₹22,460.00',
      'Gross: ₹58,460.00',
      'Employee fund contribution: ₹1,540.00',
      'Professional tax: ₹210.00',
      'Net pay: ₹56,710.00',
    ]);
    expect(payslip(april.result)).toEqual([
      'Basic: ₹24,000.00',
      'House rent allowance: ₹12,000.00',
      'Fund wage: ₹16,500.00', // ceiling raised
      'Employer fund contribution: ₹1,898.00', // 16,500 × 11.5 % = 1,897.50 → nearest rupee
      'Special allowance: ₹22,102.00',
      'Gross: ₹58,102.00',
      'Employee fund contribution: ₹1,898.00',
      'Professional tax: ₹210.00',
      'Net pay: ₹55,994.00',
    ]);
  });

  it('explains each component with the rule versions it used', () => {
    const { result } = runPayroll(book, '2026-04-15', KA);
    const explain = (name: string) =>
      formatExplain(result.explain.find((c) => c.name === name)?.steps ?? []);
    expect(explain('employer_fund')).toEqual([
      'round_rupee(fund_wage * demo_fund.employer_rate) = ₹1,898.00',
      '  fund_wage * demo_fund.employer_rate = ₹1,897.50',
      '    fund_wage = ₹16,500.00',
      '    demo_fund.employer_rate = 11.5%  [demo_fund.employer_rate @ demo_fund.2026]',
    ]);
    expect(explain('fund_wage')).toEqual([
      'min(basic, demo_fund.wage_ceiling) = ₹16,500.00',
      '  basic = ₹24,000.00',
      '  demo_fund.wage_ceiling = ₹16,500.00  [demo_fund.wage_ceiling @ demo_fund.2026]',
    ]);
    expect(explain('basic')).toEqual([
      'round_rupee(ctc_monthly * demo_wage_def.basic_share) = ₹24,000.00',
      '  ctc_monthly * demo_wage_def.basic_share = ₹24,000.00',
      '    ctc_monthly = ₹60,000.00',
      '    demo_wage_def.basic_share = 40%  [demo_wage_def.basic_share @ demo_wage_def.old]',
    ]);
    expect(explain('prof_tax')).toEqual([
      'slab(demo_prof_tax.monthly, gross) = ₹210.00  [demo_prof_tax.monthly @ demo_prof_tax.2025]',
      '  gross = ₹58,102.00',
    ]);
    const employee = result.explain.find((c) => c.name === 'employee_fund');
    expect(employee?.eligible).toBe(true);
    expect(formatExplain(employee?.eligibilitySteps ?? [])).toEqual([
      'basic > ₹0 = true',
      '  basic = ₹24,000.00',
    ]);
    expect(result.versionIds).toEqual([
      'demo_fund.2026',
      'demo_prof_tax.2025',
      'demo_wage_def.old',
    ]);
  });

  it('pins each run; the pins differ only in the changed pack', () => {
    const march = runPayroll(book, '2026-03-15', KA);
    const april = runPayroll(book, '2026-04-15', KA);
    expect(march.pin.versionIds).toEqual([
      'demo_fund.2025',
      'demo_prof_tax.2025',
      'demo_salary.2025',
      'demo_wage_def.old',
      'demo_wage_def.regime.IN',
    ]);
    expect(diffPins(book, march.pin, april.pin)).toEqual([
      { packKey: 'demo_fund', onlyInA: ['demo_fund.2025'], onlyInB: ['demo_fund.2026'] },
    ]);
  });

  it('a state on the new Code gets the new wage definition from the same structure', () => {
    const { result, pin } = runPayroll(book, '2026-04-15', MH);
    expect(payslip(result).slice(0, 2)).toEqual([
      'Basic: ₹33,000.00',
      'House rent allowance: ₹16,500.00',
    ]);
    expect(pin.versionIds).toContain('demo_wage_def.regime.MH');
  });

  it('replays an April run identically after a later correction is added', () => {
    const original = runPayroll(book, '2026-04-15', MH);
    const correction = version({
      id: 'demo_fund.mh.2026',
      packKey: 'demo_fund',
      scope: MH,
      effectiveFrom: '2026-04-01',
      values: { ...fundV2.values, wage_ceiling: money(1_800_000) },
    });
    const updated = RuleBook.create({ packs: ALL_PACKS, versions: [...ALL_VERSIONS, correction] });
    const rerun = runPayroll(updated, '2026-04-15', MH);
    expect(payslip(rerun.result)).not.toEqual(payslip(original.result));
    expect(diffPins(updated, original.pin, rerun.pin)).toEqual([
      { packKey: 'demo_fund', onlyInA: ['demo_fund.2026'], onlyInB: ['demo_fund.mh.2026'] },
    ]);
    const replay = runPayroll(updated.pinned(original.pin), '2026-04-15', MH);
    expect(replay.result.explain).toEqual(original.result.explain);
    expect(replay.pin).toEqual(original.pin);
  });
});
