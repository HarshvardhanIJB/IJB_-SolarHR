/**
 * GOLDEN CASES against the frozen, INVENTED rule book (fixtures/frozen-book.ts). Every expected
 * figure is worked out by hand in the comments from the invented values:
 *   PF 10 % / 10 %, EPS 7.5 %, EDLI 0.4 %, admin 0.6 %; ceiling ₹14,000, ₹22,000 from 17 Sep 2026;
 *   ESI 1 % / 3 % (rounded up), ceiling ₹20,000, no employee share at ≤ ₹150/day;
 *   wages_definition (new_code): exclusions above 40 % of all remuneration are added back;
 *   PT state XA: ≤ ₹10,000 nil, ≤ ₹20,000 ₹150, above ₹250 (₹350 in February), cap ₹2,600 a year;
 *   PT/LWF state XB: none; LWF XA ₹20 / ₹60 in June and December;
 *   deduction cap 50 % (60 % with cooperative) of wages for wages up to ₹30,000.
 * Policy (fixtures/employees.ts): calendar-day proration rounded to the rupee, apportioning to
 * the paisa, TDS instalments to the rupee. People and salaries are invented.
 */
import { describe, expect, it } from 'vitest';
import { computeEmployee, type EmployeeInput, type EmployeeResult } from '../index';
import {
  amounts,
  asPeriod,
  employee,
  fixedSalary,
  POLICY,
  rs,
  show,
  totals,
} from './fixtures/employees';
import { frozenBook } from './fixtures/frozen-book';

const book = frozenBook();
const run = (input: EmployeeInput) => computeEmployee(book, input);
const blocking = (r: EmployeeResult) => r.issues.filter((i) => i.severity === 'blocking');
const codes = (r: EmployeeResult) => r.issues.map((i) => i.code);

describe('full month', () => {
  it('Aug 2026, ₹22,000: earnings, PF, ESI, PT and net', () => {
    const r = run(
      employee('2026-08', { tax: { ...employee('2026-08').tax, ytdTaxableSalary: rs(88000) } }),
    );
    expect(blocking(r)).toEqual([]);
    expect(r.status).toBe('ok');
    // Bases: basic_da 12,000; excluded (HRA) 6,000; all remuneration 22,000; 40 % = 8,800 > 6,000
    // so no add-back; Code wages = 12,000 + 4,000 = 16,000 = PF and ESI wage.
    // PF: min(16,000, 14,000) = 14,000 → employee 1,400; employer 1,400 = EPS 1,050 + EPF 350;
    //     EDLI 14,000 × 0.4 % = 56; admin 14,000 × 0.6 % = 84.00.
    // ESI: covered (16,000 ≤ 20,000); 160.00 → 160; employer 480.
    // PT XA: 22,000 > 20,000 → 250. LWF: August is not a deduction month.
    // TDS: 88,000 + 22,000 + 7 × 22,000 = 264,000 − 70,000 = 194,000 < 4 lakh → nil.
    expect(amounts(r)).toEqual({
      'earning.basic': '12000.00',
      'earning.hra': '6000.00',
      'earning.special': '4000.00',
      'pf.employer_epf': '350.00',
      'pf.eps': '1050.00',
      'pf.edli': '56.00',
      'pf.admin': '84.00',
      'esi.employer': '480.00',
      'pf.employee': '1400.00',
      'esi.employee': '160.00',
      'pt.employee': '250.00',
    });
    // Net = 22,000 − (1,400 + 160 + 250) = 20,190; employer 350 + 1,050 + 56 + 84 + 480 = 2,020.
    expect(totals(r)).toEqual({
      gross: '22000.00',
      deductions: '1810.00',
      net: '20190.00',
      employer: '2020.00',
    });
    expect(r.facts.esi).toMatchObject({ covered: true, contributionPeriod: '1' });
    expect(r.facts.tax).toMatchObject({
      law: 'it_act_2025',
      taxYear: '2026-27',
      annualTax: '0',
      projectedSalary: '26400000',
    });
    expect(r.pin.versionIds).toContain('t.pf.1');
    // Wage bases each earning counted towards (sensitivity of wages_definition.bases).
    const hra = r.lines.find((l) => l.code === 'earning.hra');
    expect(hra?.wageBases).toEqual(['excluded_total', 'total_remuneration']);
    expect(r.lines.find((l) => l.code === 'earning.special')?.wageBases).toContain('pf_wage');
  });
});

describe('joiners and leavers (calendar days, rounded to the rupee)', () => {
  it('mid-month joiner on 12 Aug: 20 of 31 days', () => {
    const r = run(employee('2026-08', { employment: { joiningDate: '2026-08-12' } }));
    // basic 12,000 × 20/31 = 7,741.94 → 7,742; HRA 3,870.97 → 3,871; special 2,580.65 → 2,581.
    // Code wages 7,742 + 2,581 = 10,323 (HRA 3,871 < 40 % of 14,194).
    // PF 1,032.30 → 1,032; EPS 774.225 → 774; EPF 258; EDLI 41.292 → 41; admin 61.938 → 61.94.
    // ESI 103.23 → 104; employer 309.69 → 310. PT on 14,194 → 150.
    expect(amounts(r)).toEqual({
      'earning.basic': '7742.00',
      'earning.hra': '3871.00',
      'earning.special': '2581.00',
      'pf.employer_epf': '258.00',
      'pf.eps': '774.00',
      'pf.edli': '41.00',
      'pf.admin': '61.94',
      'esi.employer': '310.00',
      'pf.employee': '1032.00',
      'esi.employee': '104.00',
      'pt.employee': '150.00',
    });
    expect(totals(r)).toMatchObject({ gross: '14194.00', net: '12908.00' });
    expect(r.facts.time).toMatchObject({ employedDays: '20', basisDays: '31', payableDays: '20' });
  });

  it('mid-month leaver on 10 Aug: 10 of 31 days', () => {
    const r = run(
      employee('2026-08', { employment: { joiningDate: '2024-01-01', exitDate: '2026-08-10' } }),
    );
    // 12,000 × 10/31 = 3,870.97 → 3,871; 1,935.48 → 1,935; 1,290.32 → 1,290; gross 7,096.
    // Code wages 5,161: PF 516.10 → 516; EPS 387.075 → 387; EPF 129; EDLI 20.644 → 21;
    // admin 30.966 → 30.97. ESI 51.61 → 52; 154.83 → 155. PT: 7,096 ≤ 10,000 → nil.
    expect(amounts(r)).toEqual({
      'earning.basic': '3871.00',
      'earning.hra': '1935.00',
      'earning.special': '1290.00',
      'pf.employer_epf': '129.00',
      'pf.eps': '387.00',
      'pf.edli': '21.00',
      'pf.admin': '30.97',
      'esi.employer': '155.00',
      'pf.employee': '516.00',
      'esi.employee': '52.00',
    });
    // Net 7,096 − 516 − 52 = 6,528. Leaving this month: no remaining periods for TDS.
    expect(totals(r)).toMatchObject({ gross: '7096.00', net: '6528.00' });
    expect(r.facts.tax?.periodsRemainingAfterThis).toBe('0');
  });

  it('joins 11 Aug and leaves 25 Aug: 15 of 31 days', () => {
    const r = run(
      employee('2026-08', { employment: { joiningDate: '2026-08-11', exitDate: '2026-08-25' } }),
    );
    // 12,000 × 15/31 = 5,806.45 → 5,806; 2,903.23 → 2,903; 1,935.48 → 1,935; gross 10,644.
    // Code wages 7,741: PF 774.10 → 774; EPS 580.575 → 581; EPF 193; EDLI 30.964 → 31;
    // admin 46.446 → 46.45. ESI 77.41 → 78; 232.23 → 233. PT on 10,644 → 150.
    expect(amounts(r)).toMatchObject({
      'earning.basic': '5806.00',
      'earning.hra': '2903.00',
      'earning.special': '1935.00',
      'pf.employee': '774.00',
      'pf.eps': '581.00',
      'pf.employer_epf': '193.00',
      'pf.edli': '31.00',
      'pf.admin': '46.45',
      'esi.employee': '78.00',
      'esi.employer': '233.00',
      'pt.employee': '150.00',
    });
    // 10,644 − 774 − 78 − 150 = 9,642.
    expect(totals(r)).toMatchObject({ gross: '10644.00', net: '9642.00' });
    expect(r.facts.time).toMatchObject({
      employedFrom: '2026-08-11',
      employedTo: '2026-08-25',
      payableDays: '15',
    });
  });
});

describe('PF ceiling and settings (Aug 2026, ceiling ₹14,000)', () => {
  const pfLines = (r: EmployeeResult) => {
    const a = amounts(r);
    return {
      employee: a['pf.employee'],
      eps: a['pf.eps'],
      epf: a['pf.employer_epf'],
      edli: a['pf.edli'],
      admin: a['pf.admin'],
    };
  };
  it('below the ceiling: PF wage 10,323 (joiner case) — covered above', () => {
    const r = run(employee('2026-08', { employment: { joiningDate: '2026-08-12' } }));
    expect(r.facts.pf?.contributionWage).toBe(rs(10323));
  });
  it('at the ceiling: Code wages exactly 14,000', () => {
    // basic 10,000 + special 4,000; HRA 3,000 < 40 % of 17,000 → no add-back → 14,000.
    const r = run(
      employee('2026-08', { salary: [fixedSalary({ basic: 10000, hra: 3000, special: 4000 })] }),
    );
    // 1,400; EPS 1,050; EPF 350; EDLI 56; admin 84.
    expect(pfLines(r)).toEqual({
      employee: '1400.00',
      eps: '1050.00',
      epf: '350.00',
      edli: '56.00',
      admin: '84.00',
    });
    expect(r.facts.pf?.contributionWage).toBe(rs(14000));
  });
  it('above the ceiling, restricted: 16,000 → 14,000', () => {
    const r = run(employee('2026-08'));
    expect(pfLines(r)).toEqual({
      employee: '1400.00',
      eps: '1050.00',
      epf: '350.00',
      edli: '56.00',
      admin: '84.00',
    });
  });
  it('above the ceiling on full wages, with 2 % voluntary PF', () => {
    const base = employee('2026-08');
    const r = run({
      ...base,
      statutory: {
        ...base.statutory,
        pf: {
          restrictToCeiling: false,
          epsMember: true,
          ageYears: 30,
          voluntary: { percent: '2' },
        },
      },
    });
    // Contribution wage 16,000: employee 1,600; employer 1,600 = EPS 1,050 (pensionable wage
    // still capped at 14,000) + EPF 550; EDLI on 14,000 = 56; admin 16,000 × 0.6 % = 96.
    // Voluntary PF 16,000 × 2 % = 320 (policy formula, nearest rupee).
    expect(pfLines(r)).toEqual({
      employee: '1600.00',
      eps: '1050.00',
      epf: '550.00',
      edli: '56.00',
      admin: '96.00',
    });
    expect(amounts(r)['pf.voluntary']).toBe('320.00');
    expect(r.lines.find((l) => l.code === 'pf.voluntary')?.section).toBe('deductions');
  });
});

describe('ESI ceiling and contribution period (Aug 2026, ceiling ₹20,000)', () => {
  const esi = (basic: number, coveredEarlierInPeriod = false) => {
    const base = employee('2026-08', { salary: [fixedSalary({ basic })] });
    const r = run({
      ...base,
      statutory: { ...base.statutory, esi: { ...base.statutory.esi, coveredEarlierInPeriod } },
    });
    const a = amounts(r);
    return {
      employee: a['esi.employee'],
      employer: a['esi.employer'],
      covered: r.facts.esi?.covered,
    };
  };
  it('just below: 19,999 → 199.99 → 200 and 599.97 → 600 (rounded up)', () => {
    expect(esi(19999)).toEqual({ employee: '200.00', employer: '600.00', covered: true });
  });
  it('at the ceiling: 20,000 is covered → 200 / 600', () => {
    expect(esi(20000)).toEqual({ employee: '200.00', employer: '600.00', covered: true });
  });
  it('just above: 20,001 is not covered → no ESI lines', () => {
    expect(esi(20001)).toEqual({ employee: undefined, employer: undefined, covered: false });
  });
  it('crossing mid contribution period: covered earlier in the period, now 25,000 → 250 / 750', () => {
    expect(esi(25000, true)).toEqual({ employee: '250.00', employer: '750.00', covered: true });
  });
});

describe('professional tax and labour welfare fund', () => {
  it('special month: February 2027 deducts ₹350', () => {
    const r = run(employee('2027-02'));
    expect(amounts(r)['pt.employee']).toBe('350.00');
  });
  it('annual cap: ₹2,400 already deducted, cap ₹2,600 → only ₹200 in February', () => {
    const r = run(
      employee('2027-02', { ytd: { professionalTax: rs(2400), ptBasisGrossBefore: 0n } }),
    );
    expect(amounts(r)['pt.employee']).toBe('200.00');
    expect(codes(r)).toContain('PT_ANNUAL_CAP_REACHED');
  });
  it('women up to ₹30,000 pay nil in XA', () => {
    const base = employee('2026-08');
    const r = run({
      ...base,
      statutory: { ...base.statutory, professionalTax: { isWoman: true, exempt: false } },
    });
    expect(amounts(r)['pt.employee']).toBeUndefined();
  });
  it('a state with none (XB): no PT, no LWF, no blocking issue', () => {
    const r = run(employee('2026-12', { scope: { country: 'IN', state: 'XB', entity: 'INVCO' } }));
    expect(r.status).toBe('ok');
    expect(
      Object.keys(amounts(r)).filter((c) => c.startsWith('pt.') || c.startsWith('lwf.')),
    ).toEqual([]);
  });
  it('LWF in December in XA: employee ₹20, employer ₹60', () => {
    const r = run(employee('2026-12'));
    expect(amounts(r)).toMatchObject({ 'lwf.employee': '20.00', 'lwf.employer': '60.00' });
  });
  it('a state with no rule blocks the employee with NO_RULE', () => {
    const r = run(employee('2026-08', { scope: { country: 'IN', state: 'ZZ' } }));
    expect(r.status).toBe('blocked');
    expect(blocking(r).map((i) => [i.code, i.params.pack])).toEqual(
      expect.arrayContaining([
        ['NO_RULE', 'professional_tax'],
        ['NO_RULE', 'lwf'],
      ]),
    );
  });
});

describe('loss of pay', () => {
  it('3 LOP days in August: 28 of 31 days', () => {
    const r = run(employee('2026-08', { time: { lopDays: '3' } }));
    // 12,000 × 28/31 = 10,838.71 → 10,839; 5,419.35 → 5,419; 3,612.90 → 3,613; gross 19,871.
    // Code wages 14,452 → PF capped 14,000: 1,400. ESI 144.52 → 145; 433.56 → 434. PT 150.
    expect(amounts(r)).toMatchObject({
      'earning.basic': '10839.00',
      'earning.hra': '5419.00',
      'earning.special': '3613.00',
      'pf.employee': '1400.00',
      'esi.employee': '145.00',
      'esi.employer': '434.00',
      'pt.employee': '150.00',
    });
    // 19,871 − 1,400 − 145 − 150 = 18,176.
    expect(totals(r)).toMatchObject({ gross: '19871.00', net: '18176.00' });
  });

  it('2 LOP days for July reported late in August become negative arrears for July', () => {
    const july = employee('2026-07');
    const julyResult = run(july);
    const r = run(
      employee('2026-08', {
        time: { lopDays: '0', lateLop: [{ periodFrom: '2026-07-01', days: '2' }] },
        history: [{ input: asPeriod(july), result: julyResult }],
      }),
    );
    expect(blocking(r)).toEqual([]);
    // July recomputed with 29 of 31 days: basic 11,225.81 → 11,226 (−774); HRA 5,612.90 → 5,613
    // (−387); special 3,741.94 → 3,742 (−258). Code wages 14,968 → PF still 1,400 (no PF arrears).
    // ESI on 14,968: 149.68 → 150 (−10); employer 449.04 → 450 (−30). PT on 20,581: still 250.
    const a = amounts(r);
    expect(a).toMatchObject({
      'arrears.2026-07-01.earning.basic': '-774.00',
      'arrears.2026-07-01.earning.hra': '-387.00',
      'arrears.2026-07-01.earning.special': '-258.00',
      'arrears.2026-07-01.esi.employee': '-10.00',
      'arrears.2026-07-01.esi.employer': '-30.00',
    });
    expect(Object.keys(a).filter((c) => c.startsWith('arrears.')).length).toBe(5);
    // August itself is a full month (PT on 22,000 excluding arrears: 250).
    // Gross 22,000 − 1,419 = 20,581; deductions 1,400 + 160 + 250 − 10 = 1,800; net 18,781.
    expect(totals(r)).toEqual({
      gross: '20581.00',
      deductions: '1800.00',
      net: '18781.00',
      employer: '1990.00',
    });
    const line = r.lines.find((l) => l.code === 'arrears.2026-07-01.earning.basic');
    expect(line).toMatchObject({
      section: 'arrears',
      forPeriod: '2026-07-01',
      labelKey: 'payroll.line.arrears',
    });
  });
});

describe('revision with three months of arrears across the PF ceiling change', () => {
  // Basic 12,000 → 15,000 from 1 Jul 2026, decided in October. July–September were paid at the
  // old salary; September 2026 straddles the PF ceiling change on 17 Sep (apportion_wages).
  const oldSalary = fixedSalary({ basic: 12000, hra: 6000, special: 4000 }, '2024-04-01');
  const newSalary = fixedSalary({ basic: 15000, hra: 6000, special: 4000 }, '2026-07-01');
  const paid = ['2026-07', '2026-08', '2026-09'].map((ym) => {
    const input = employee(ym, { salary: [oldSalary] });
    return { input: asPeriod(input), result: run(input) };
  });

  it('September as paid (old salary) splits PF 1–16 / 17–30', () => {
    const sep = paid[2]?.result as EmployeeResult;
    // Parts of 16 and 14 days; wages apportioned to the paisa (last part takes the remainder):
    //   1–16: basic 6,400, HRA 3,200, special 2,133.33 → Code wages 8,533.33 (ceiling 14,000)
    //         PF 853.33 → 853; EPS 639.99975 → 640; EPF 213; EDLI 34.13 → 34; admin 51.20
    //  17–30: basic 5,600, HRA 2,800, special 1,866.67 → 7,466.67 (ceiling 22,000)
    //         PF 746.67 → 747; EPS 560.00025 → 560; EPF 187; EDLI 29.87 → 30; admin 44.80
    expect(amounts(sep)).toMatchObject({
      'pf.employee': '1600.00',
      'pf.eps': '1200.00',
      'pf.employer_epf': '400.00',
      'pf.edli': '64.00',
      'pf.admin': '96.00',
      'esi.employee': '160.00',
    });
    expect(sep.facts.pf).toMatchObject({
      segments: 2,
      strategy: 'apportion_wages',
      contributionWage: rs(16000),
    });
    expect(sep.pin.versionIds).toEqual(expect.arrayContaining(['t.pf.1', 't.pf.2']));
  });

  it('October pays the new salary plus arrears for July, August and September', () => {
    const r = run(
      employee('2026-10', {
        salary: [oldSalary, newSalary],
        tax: { ...employee('2026-10').tax, ytdTaxableSalary: rs(132000) },
        history: paid,
      }),
    );
    expect(blocking(r)).toEqual([]);
    // New salary: Code wages 15,000 + 4,000 = 19,000 (HRA 6,000 < 40 % of 25,000).
    // July, August (ceiling 14,000): PF unchanged; ESI 190 / 570 vs 160 / 480 → +30 / +90.
    // September new: 1–16 Code wages 10,133.33 → PF 1,013, EPS 760, EPF 253, EDLI 41, admin 60.80;
    //   17–30 8,866.67 → PF 887, EPS 665, EPF 222, EDLI 35, admin 53.20.
    //   Totals 1,900 / 1,425 / 475 / 76 / 114.00 vs paid 1,600 / 1,200 / 400 / 64 / 96.00.
    // October (ceiling 22,000): PF on 19,000 = 1,900; EPS 1,425; EPF 475; EDLI 76; admin 114.
    expect(amounts(r)).toEqual({
      'earning.basic': '15000.00',
      'earning.hra': '6000.00',
      'earning.special': '4000.00',
      'arrears.2026-07-01.earning.basic': '3000.00',
      'arrears.2026-07-01.esi.employer': '90.00',
      'arrears.2026-07-01.esi.employee': '30.00',
      'arrears.2026-08-01.earning.basic': '3000.00',
      'arrears.2026-08-01.esi.employer': '90.00',
      'arrears.2026-08-01.esi.employee': '30.00',
      'arrears.2026-09-01.earning.basic': '3000.00',
      'arrears.2026-09-01.pf.employer_epf': '75.00',
      'arrears.2026-09-01.pf.eps': '225.00',
      'arrears.2026-09-01.pf.edli': '12.00',
      'arrears.2026-09-01.pf.admin': '18.00',
      'arrears.2026-09-01.esi.employer': '90.00',
      'arrears.2026-09-01.pf.employee': '300.00',
      'arrears.2026-09-01.esi.employee': '30.00',
      'pf.employer_epf': '475.00',
      'pf.eps': '1425.00',
      'pf.edli': '76.00',
      'pf.admin': '114.00',
      'esi.employer': '570.00',
      'pf.employee': '1900.00',
      'esi.employee': '190.00',
      'pt.employee': '250.00',
    });
    // Gross 25,000 + 9,000 = 34,000; deductions 1,900 + 190 + 250 + 390 = 2,730; net 31,270.
    // Employer 2,660 + arrears 600 = 3,260. TDS: (132,000 + 25,000 + 5 × 25,000) − 70,000 and
    // with arrears +9,000 both stay below ₹4 lakh → nil.
    expect(totals(r)).toEqual({
      gross: '34000.00',
      deductions: '2730.00',
      net: '31270.00',
      employer: '3260.00',
    });
    expect(Object.keys(r.pins.arrears).sort()).toEqual(['2026-07-01', '2026-08-01', '2026-09-01']);
    expect(r.pins.arrears['2026-09-01']?.versionIds).toEqual(
      expect.arrayContaining(['t.pf.1', 't.pf.2']),
    );
    expect(r.lines.find((l) => l.code === 'arrears.2026-07-01.earning.basic')?.taxable).toBe(true);
  });

  it('arrears already paid are not paid twice', () => {
    const october = employee('2026-10', { salary: [oldSalary, newSalary], history: paid });
    const octResult = run(october);
    const r = run(
      employee('2026-11', {
        salary: [oldSalary, newSalary],
        history: [...paid, { input: asPeriod(october), result: octResult }],
      }),
    );
    expect(Object.keys(amounts(r)).filter((c) => c.startsWith('arrears.'))).toEqual([]);
  });
});

describe('mid-period PF ceiling change (17 Sep 2026), both strategies', () => {
  // Basic 30,000 only, restricted to the ceiling. Parts 1–16 (16 days, ceiling 14,000) and
  // 17–30 (14 days, ceiling 22,000).
  const sep = (strategy?: 'apportion_wages' | 'apportion_contributions') =>
    run(
      employee('2026-09', {
        salary: [fixedSalary({ basic: 30000 })],
        policy: strategy ? { ...POLICY, midPeriod: { default: strategy } } : POLICY,
      }),
    );
  const pf = (r: EmployeeResult) => {
    const a = amounts(r);
    return [
      a['pf.employee'],
      a['pf.eps'],
      a['pf.employer_epf'],
      a['pf.edli'],
      a['pf.admin'],
      show(r.facts.pf?.contributionWage ?? 0n),
    ];
  };

  it('apportion_wages (default for PF): the ceiling applies as is to each part', () => {
    // 1–16: wage 16,000 → min(16,000, 14,000) = 14,000 → 1,400 / EPS 1,050 / EPF 350 / EDLI 56 / 84.
    // 17–30: wage 14,000 → min(14,000, 22,000) = 14,000 → the same.
    // Total 2,800 / 2,100 / 700 / 112 / 168 on 28,000.
    expect(pf(sep())).toEqual(['2800.00', '2100.00', '700.00', '112.00', '168.00', '28000.00']);
    expect(pf(sep('apportion_wages'))).toEqual(pf(sep()));
  });

  it('apportion_contributions: full month under each part, results × days (ceiling pro rata)', () => {
    // 1–16 on 30,000 (ceiling 14,000): 1,400 × 16/30 = 746.67; EPS 1,050 → 560.00; EPF 350 → 186.67;
    //   EDLI 56 → 29.87; admin 84 → 44.80; wage 14,000 → 7,466.67.
    // 17–30 (ceiling 22,000): 2,200 × 14/30 = 1,026.67; EPS 1,650 → 770.00; EPF 550 → 256.67;
    //   EDLI 88 → 41.07; admin 132 → 61.60; wage 22,000 → 10,266.67.
    expect(pf(sep('apportion_contributions'))).toEqual([
      '1773.34',
      '1330.00',
      '443.34',
      '70.94',
      '106.40',
      '17733.34',
    ]);
  });
});

describe('deduction cap, carry-forward and negative net', () => {
  it('recoveries beyond the 50 % cap are carried forward (wages ₹22,000 ≤ ₹30,000)', () => {
    const r = run(
      employee('2026-08', {
        deductions: [
          { code: 'adv1', amount: rs(3000), type: 'advance', section: 'recovery' },
          { code: 'loan1', amount: rs(8000), type: 'loan', section: 'recovery' },
        ],
      }),
    );
    // Cap = round_down_rupee(22,000 × 50 %) = 11,000. Statutory 1,810 first → room 9,190.
    // Priority loan before advance: loan 8,000 in full; advance limited to 1,190; 1,810 carried.
    const a = amounts(r);
    expect([a['recovery.loan1'], a['recovery.adv1']]).toEqual(['8000.00', '1190.00']);
    expect(r.lines.find((l) => l.code === 'recovery.adv1')?.requested).toBe(rs(3000));
    expect(r.carryForwards).toEqual([
      { code: 'adv1', type: 'advance', amount: rs(1810), reason: 'DEDUCTION_CAP' },
    ]);
    // Net 22,000 − 1,810 − 9,190 = 11,000 (exactly the protected half).
    expect(totals(r)).toMatchObject({ net: '11000.00', deductions: '11000.00' });
    // Shown in the order recovered (policy priority), not input order.
    expect(r.lines.map((l) => l.code).slice(-2)).toEqual(['recovery.loan1', 'recovery.adv1']);
  });

  it('above the cap coverage (wages ₹40,000): a recovery larger than net pay is carried forward', () => {
    const r = run(
      employee('2026-08', {
        salary: [fixedSalary({ basic: 40000 })],
        deductions: [{ code: 'loan1', amount: rs(45000), type: 'loan', section: 'recovery' }],
        tax: { ...employee('2026-08').tax, ytdTaxableSalary: rs(160000) },
      }),
    );
    // No cap (40,000 > 30,000). PF 1,400 (capped wage), no ESI, PT 250; TDS: 160,000 + 40,000 +
    // 7 × 40,000 = 480,000 − 70,000 = 410,000 → 1,000, fully rebated → nil.
    // Available after statutory: 40,000 − 1,650 = 38,350 → loan 38,350, 6,650 carried.
    expect(amounts(r)['recovery.loan1']).toBe('38350.00');
    expect(r.carryForwards).toEqual([
      { code: 'loan1', type: 'loan', amount: rs(6650), reason: 'NET_PAY_INSUFFICIENT' },
    ]);
    expect(totals(r).net).toBe('0.00');
    expect(codes(r)).toContain('CARRIED_FORWARD');
  });

  it('negative pay (late LOP larger than this month) becomes an adjustment and a carry-forward', () => {
    const july = employee('2026-07');
    const r = run(
      employee('2026-08', {
        employment: { joiningDate: '2024-01-01', exitDate: '2026-08-01' },
        time: { lopDays: '0', lateLop: [{ periodFrom: '2026-07-01', days: '10' }] },
        history: [{ input: asPeriod(july), result: run(july) }],
      }),
    );
    // August: 1 of 31 days → 387 + 194 + 129 = 710; PF on 516: 52 (EPS 39, EPF 13, EDLI 2, admin 3.10);
    // ESI 6 / 16; PT nil.
    // July with 21 of 31 days: 8,129 + 4,065 + 2,710 = 14,904 → −7,096; Code wages 10,839:
    // PF 1,084 (−316), EPS 813 (−237), EPF 271 (−79), EDLI 43 (−13), admin 65.03 (−18.97);
    // ESI 109 (−51) / 326 (−154); PT 150 (−100).
    // Gross 710 − 7,096 = −6,386; refunds 316 + 51 + 100 → available −5,919: PF 52 and ESI 6
    // cannot be deducted (carried), and 5,919 is carried as NEGATIVE_NET via an adjustment.
    expect(amounts(r)).toMatchObject({
      'pf.employee': '0.00',
      'esi.employee': '0.00',
      'adjustment.negative_net': '5919.00',
      'arrears.2026-07-01.pf.employee': '-316.00',
      'arrears.2026-07-01.pt.employee': '-100.00',
    });
    expect(r.carryForwards).toEqual([
      { code: 'pf.employee', type: 'pf.employee', amount: rs(52), reason: 'NET_PAY_INSUFFICIENT' },
      { code: 'esi.employee', type: 'esi.employee', amount: rs(6), reason: 'NET_PAY_INSUFFICIENT' },
      { code: 'negative_net', type: 'carry_forward', amount: rs(5919), reason: 'NEGATIVE_NET' },
    ]);
    // Gross −6,386 + 5,919 = −467 = deductions (refunds); net 0.
    expect(totals(r)).toMatchObject({ gross: '-467.00', deductions: '-467.00', net: '0.00' });
    expect(codes(r)).toContain('NEGATIVE_NET');
  });

  it('a carried-forward amount is recovered first next period', () => {
    const r = run(
      employee('2026-09', {
        deductions: [{ code: 'loan1', amount: rs(1000), type: 'loan', section: 'recovery' }],
        carryForwards: [
          {
            code: 'adv1',
            amount: rs(1810),
            type: 'carry_forward',
            reason: 'DEDUCTION_CAP',
            fromPeriod: '2026-08-01',
          },
        ],
      }),
    );
    expect(
      r.lines.filter((l) => l.section === 'recoveries').map((l) => [l.code, show(l.amount)]),
    ).toEqual([
      ['carried.adv1', '1810.00'],
      ['recovery.loan1', '1000.00'],
    ]);
  });
});

describe('rounding at half a rupee', () => {
  it('proration on fixed 30 days: 6,172.50 → 6,173 and 617.49 → 617', () => {
    const salary = fixedSalary({ basic: 12345 });
    salary.components.push({
      name: 'special',
      formula: 'special_amount',
      pay: { category: 'other_allowances', prorate: true, taxable: true },
    });
    salary.variables.special_amount = { type: 'money', value: 123498n };
    const r = run(
      employee('2026-11', {
        salary: [salary],
        employment: { joiningDate: '2026-11-16' },
        policy: { ...POLICY, proration: { method: 'fixed_days', days: 30 } },
      }),
    );
    // Nov has 30 days; employed 16–30 = 15 days; payable 30 − 15 not employed = 15 of 30.
    // basic 12,345 × 15/30 = 6,172.50 → 6,173 (half away from zero); special 1,234.98 × 15/30 = 617.49 → 617.
    expect(amounts(r)).toMatchObject({ 'earning.basic': '6173.00', 'earning.special': '617.00' });
    expect(r.facts.time).toMatchObject({ basisDays: '30', payableDays: '15' });
  });

  it('PF 1,234.50 → 1,235, EPS 925.875 → 926; ESI 123.45 → 124 (always up)', () => {
    const r = run(employee('2026-11', { salary: [fixedSalary({ basic: 12345 })] }));
    // Code wages 12,345 (ceiling 22,000): PF 1,234.50 → 1,235; EPS 925.875 → 926; EPF 309;
    // EDLI 49.38 → 49. ESI 123.45 → 124; employer 370.35 → 371.
    expect(amounts(r)).toMatchObject({
      'pf.employee': '1235.00',
      'pf.eps': '926.00',
      'pf.employer_epf': '309.00',
      'pf.edli': '49.00',
      'esi.employee': '124.00',
      'esi.employer': '371.00',
    });
  });
});

describe('TDS in both regimes and both tax-law versions (basic ₹1,00,000 a month)', () => {
  const taxCase = (
    ym: string,
    regime: 'new' | 'old',
    ytdTaxable: number,
    ytdTds: number,
    taxYearEnd: string,
    extra: Partial<EmployeeInput> = {},
  ) => {
    const base = employee(ym, { salary: [fixedSalary({ basic: 100000 })] });
    return run({
      ...base,
      tax: {
        ...base.tax,
        regime,
        taxYearEnd,
        ytdTaxableSalary: rs(ytdTaxable),
        ytdTds: rs(ytdTds),
      },
      ...extra,
    });
  };

  it('Jan 2026, Income-tax Act 1961 version, new regime', () => {
    const r = taxCase('2026-01', 'new', 900000, 99000, '2026-03-31');
    // Projection 900,000 + 100,000 + 2 × 100,000 = 1,200,000; − 60,000 = 1,140,000.
    // Tax 10 % × 400,000 + 20 % × 440,000 = 128,000; no rebate; cess 5 % 6,400 → 134,400.
    // Still due 134,400 − 99,000 = 35,400 over 3 periods = 11,800.
    expect(amounts(r).tds).toBe('11800.00');
    expect(r.facts.tax).toMatchObject({
      law: 'it_act_1961',
      taxYear: '2025-26',
      annualTax: '13440000',
      section: 'S-INV-61',
    });
    expect(r.lines.find((l) => l.code === 'tds')?.labelParams).toEqual({ section: 'S-INV-61' });
  });

  it('Jan 2026, Income-tax Act 1961 version, old regime (₹10 rounding at a half)', () => {
    const r = taxCase('2026-01', 'old', 900000, 126000, '2026-03-31');
    // 1,200,000 − 40,000 = 1,160,000. 5 % × 250,000 + 20 % × 500,000 + 30 % × 160,000 = 160,500;
    // cess 8,025 → 168,525 → nearest ₹10 (half away from zero) 168,530.
    // (168,530 − 126,000) / 3 = 14,176.67 → 14,177.
    expect(amounts(r).tds).toBe('14177.00');
    expect(r.facts.tax).toMatchObject({ law: 'it_act_1961', annualTax: '16853000' });
  });

  it('Oct 2026, Income-tax Act 2025 version, new regime', () => {
    const r = taxCase('2026-10', 'new', 600000, 60000, '2027-03-31');
    // 600,000 + 100,000 + 5 × 100,000 = 1,200,000 − 70,000 = 1,130,000.
    // 10 % × 400,000 + 25 % × 330,000 = 122,500; cess 6,125 → 128,625 → 128,630.
    // (128,630 − 60,000) / 6 = 11,438.33 → 11,438.
    expect(amounts(r).tds).toBe('11438.00');
    expect(r.facts.tax).toMatchObject({
      law: 'it_act_2025',
      taxYear: '2026-27',
      annualTax: '12863000',
      section: 'S-INV-25',
    });
  });

  it('Oct 2026, Income-tax Act 2025 version, old regime', () => {
    const r = taxCase('2026-10', 'old', 600000, 84000, '2027-03-31');
    // Old slabs unchanged: 1,160,000 → 168,530; (168,530 − 84,000) / 6 = 14,088.33 → 14,088.
    expect(amounts(r).tds).toBe('14088.00');
  });

  it('Oct 2026, new regime, with a ₹50,000 one-off bonus taxed in full this month', () => {
    const r = taxCase('2026-10', 'new', 600000, 60000, '2027-03-31', {
      oneOffEarnings: [
        { code: 'bonus', amount: rs(50000), category: 'statutory_bonus', taxable: true },
      ],
    });
    // With the bonus: 1,250,000 − 70,000 = 1,180,000 → 40,000 + 95,000 = 135,000 + 6,750 = 141,750.
    // One-off tax 141,750 − 128,630 = 13,120; TDS 11,438 + 13,120 = 24,558.
    expect(amounts(r).tds).toBe('24558.00');
    expect(amounts(r)['oneoff.bonus']).toBe('50000.00');
  });
});
