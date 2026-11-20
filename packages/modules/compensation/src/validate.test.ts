import { describe, expect, it } from 'vitest';
import { bandPosition, salaryBand } from './policy';
import {
  checkStructureFormulas,
  computeSample,
  validateStructure,
  wageCategories,
  type StructureReport,
} from './validate';
import { wageFlags } from './components';
import {
  INVALID_COMPONENTS,
  VALID_COMPONENTS,
  bookWithCapShare,
  comp,
  testBook,
} from './__tests__/fixtures';

const book = testBook();
const grades = [{ code: 'L2', band: { minPaise: 700_000_00n, maxPaise: 1_050_000_00n } }];
const rupees = (paise: bigint) => paise / 100n;

function check(
  components = VALID_COMPONENTS,
  over: Partial<Parameters<typeof validateStructure>[1]> = {},
  b = book,
): StructureReport {
  return validateStructure(b, {
    components,
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    grades,
    ...over,
  });
}

describe('wage-rule validator', () => {
  it('reads the wage categories from the pack', () => {
    expect(wageCategories(book)).toContain('basic');
    expect(wageCategories(book)).toContain('hra');
  });

  it('accepts a structure under both regimes and across the band', () => {
    const report = check();
    expect(report.diagnostics).toEqual([]);
    expect(report.engineProblems).toEqual([]);
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
    // Both regimes in force during the structure's life are checked, at min, middle and max.
    expect(new Set(report.checked.map((c) => c.regime))).toEqual(new Set(['old_act', 'new_code']));
    expect(report.checked.filter((c) => c.regime === 'new_code')).toHaveLength(3);
  });

  it('refuses a structure that breaks the Code definition, naming components and the amount', () => {
    const report = check(INVALID_COMPONENTS, { effectiveFrom: '2026-04-01' });
    expect(report.ok).toBe(false);
    expect(report.findings.length).toBeGreaterThan(0);
    const finding = report.findings.find((f) => f.annualPayPaise === 700_000_00n)!;
    expect(finding.regime).toBe('new_code');
    expect(finding.capSharePercent).toBe('40');
    const names = finding.components.map((c) => c.code);
    expect(names).toContain('hra');
    expect(names).toContain('conveyance');
    expect(names).not.toContain('basic');
    // Excluded pay above 40 % of all remuneration, exactly as the pack computes it.
    expect(finding.excessPaise).toBeGreaterThan(0n);
    const expected = finding.excludedTotalPaise - (finding.totalRemunerationPaise * 40n) / 100n;
    expect(rupees(finding.excessPaise)).toBe(rupees(expected));
  });

  it('does not apply the Code rule in the old-Act period', () => {
    const report = check(INVALID_COMPONENTS, {
      effectiveFrom: '2026-01-01',
      effectiveTo: '2026-03-31',
    });
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.checked.every((c) => c.regime === 'old_act')).toBe(true);
  });

  it('takes the threshold from the pack: a higher cap share accepts the same structure', () => {
    const strict = check(INVALID_COMPONENTS, { effectiveFrom: '2026-04-01' });
    const lenient = check(
      INVALID_COMPONENTS,
      { effectiveFrom: '2026-04-01' },
      bookWithCapShare('80'),
    );
    expect(strict.ok).toBe(false);
    expect(lenient.ok).toBe(true);
  });

  it('checks every sample level, so a fixed allowance can break the rule only at the low end', () => {
    const lowEnd = [
      comp('basic', 'basic', 'round_rupee(annual_pay * 30% / 12)'),
      comp(
        'conveyance',
        'conveyance',
        'round_rupee(150000 * 1.0)'.replace('150000 * 1.0', '₹15000 * 1'),
      ),
      comp('special', 'other_allowances', 'round_rupee(annual_pay / 12) - basic - conveyance'),
    ];
    const report = check(lowEnd, {
      effectiveFrom: '2026-04-01',
      grades: [{ code: 'L1', band: { minPaise: 100_000_00n, maxPaise: 1_000_000_00n } }],
    });
    const failing = report.checked.filter((c) => !c.ok).map((c) => c.annualPayPaise);
    expect(failing).toContain(100_000_00n);
    expect(report.checked.some((c) => c.ok && c.annualPayPaise === 1_000_000_00n)).toBe(true);
  });

  it('reports formula cycles and unknown names instead of running', () => {
    const cyclic = [comp('a', 'basic', 'b + ₹1'), comp('b', 'hra', 'a + ₹1')];
    const report = check(cyclic);
    expect(report.ok).toBe(false);
    expect(report.diagnostics.some((d) => d.code === 'CYCLE')).toBe(true);
    expect(report.checked).toEqual([]);
    const unknown = checkStructureFormulas(book, [comp('x', 'basic', 'missing_thing + ₹1')]);
    expect(unknown.length).toBeGreaterThan(0);
  });

  it('rejects a pay category the wage definition does not have', () => {
    const diagnostics = checkStructureFormulas(book, [comp('x', 'made_up', '₹100')]);
    expect(diagnostics.map((d) => d.code)).toContain('UNKNOWN_CATEGORY');
  });

  it('does not depend on minimum-wage data: the issue is returned, validity is not affected', () => {
    const sample = computeSample({
      book,
      components: VALID_COMPONENTS,
      annualPaise: 840_000_00n,
      gradeCode: 'L2',
      date: '2026-05-10',
      statutory: {
        pf: { restrictToCeiling: true, epsMember: true, ageYears: 30 },
        esi: { coveredEarlierInPeriod: false, isDisabled: false, withinDisabilityWaiver: false },
        professionalTax: { isWoman: false, exempt: false },
        lwf: { applicable: false },
        minimumWage: { zone: 'zone_a', skill: 'skilled' },
      },
    });
    expect(
      sample.issues.some((i) => i.code === 'NO_RULE' && i.params.pack === 'minimum_wage'),
    ).toBe(true);
    expect(check().ok).toBe(true);
  });

  it('needs at least one level to check', () => {
    const report = check(VALID_COMPONENTS, { grades: [] });
    expect(report.ok).toBe(false);
    expect(report.warnings.map((w) => w.code)).toContain('NO_LEVELS');
    expect(check(VALID_COMPONENTS, { grades: [], levels: [500_000_00n] }).ok).toBe(true);
  });
});

describe('derived wage flags', () => {
  it('derives PF, ESI and bonus flags from the category and the regime in force', () => {
    const basicCode = wageFlags(book, 'basic', '2026-06-01')!;
    expect(basicCode.regime).toBe('new_code');
    expect(basicCode).toMatchObject({ pf: true, esi: true, bonus: true });
    const hraCode = wageFlags(book, 'hra', '2026-06-01')!;
    expect(hraCode).toMatchObject({ pf: false, shareLimited: true });
    const hraOld = wageFlags(book, 'hra', '2026-01-15')!;
    expect(hraOld.regime).toBe('old_act');
    expect(hraOld).toMatchObject({ pf: false, esi: true, bonus: false, shareLimited: false });
  });

  it('returns null where no wage definition is in force', () => {
    expect(wageFlags(book, 'basic', '2020-01-01')).toBeNull();
  });
});

describe('band position', () => {
  const band = { minPaise: 500_000_00n, maxPaise: 900_000_00n };
  it('places pay inside the band in basis points', () => {
    expect(bandPosition(band, 500_000_00n)).toMatchObject({ state: 'within', basisPoints: 0 });
    expect(bandPosition(band, 700_000_00n)).toMatchObject({ state: 'within', basisPoints: 5000 });
    expect(bandPosition(band, 900_000_00n)).toMatchObject({ state: 'within', basisPoints: 10000 });
    expect(bandPosition(band, 600_000_00n).basisPoints).toBe(2500);
  });
  it('says below and above, and by how much', () => {
    expect(bandPosition(band, 499_999_99n)).toEqual({
      state: 'below',
      basisPoints: 0,
      outsideByPaise: 1n,
    });
    expect(bandPosition(band, 950_000_00n)).toMatchObject({
      state: 'above',
      outsideByPaise: 50_000_00n,
    });
  });
  it('copes with a band of zero width', () => {
    expect(bandPosition({ minPaise: 100n, maxPaise: 100n }, 100n).state).toBe('within');
  });
  it('takes bands from the company policy pack', () => {
    const levels = salaryBand(book, 'L1', '2026-05-01');
    expect(levels).not.toBeNull();
    expect(levels!.minPaise).toBeLessThan(levels!.maxPaise);
    expect(salaryBand(book, 'L1', '2020-01-01')).toBeNull();
    expect(salaryBand(book, 'L9', '2026-05-01')).toBeNull();
  });
});
