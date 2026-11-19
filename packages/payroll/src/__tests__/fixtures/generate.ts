/**
 * Deterministic generator of INVENTED employees for invariant tests (seeded PRNG in test code
 * only; the engine itself has no randomness).
 */
import type { EmployeeInput, MidPeriodStrategy } from '../../index';
import { POLICY, employee, fixedSalary, month } from './employees';

export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MONTHS = [
  '2026-04',
  '2026-05',
  '2026-06',
  '2026-07',
  '2026-08',
  '2026-09',
  '2026-10',
  '2026-11',
  '2026-12',
  '2027-01',
  '2027-02',
  '2027-03',
];

export interface GenerateOptions {
  readonly states: readonly string[];
  readonly months?: readonly string[];
}

export function generateEmployee(
  rand: () => number,
  index: number,
  o: GenerateOptions,
): EmployeeInput {
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;
  const ym = pick(o.months ?? MONTHS);
  const period = month(ym);
  const lastDay = Number(period.to.slice(8));
  const day = (d: number) => `${ym}-${String(d).padStart(2, '0')}`;
  const basic = int(24, 240) * 500; // ≥ the invented ₹12,000 minimum wage
  const hra = rand() < 0.8 ? Math.floor((basic * int(0, 60)) / 100) : undefined;
  const special = rand() < 0.7 ? int(0, 40) * 250 : undefined;
  const joins = rand() < 0.15 ? day(int(2, lastDay)) : '2024-01-01';
  const exits = rand() < 0.15 ? day(int(Number(joins.slice(8)) || 1, lastDay)) : undefined;
  const lop = rand() < 0.25 ? `${int(0, 6)}${rand() < 0.3 ? '.5' : ''}` : '0';
  const base = employee(ym, {
    employeeId: `GEN-${String(index).padStart(4, '0')}`,
    scope: { country: 'IN', state: pick(o.states), entity: pick(['INVCO', 'INVLABS']) },
    employment: exits ? { joiningDate: joins, exitDate: exits } : { joiningDate: joins },
    salary: [
      fixedSalary({
        basic,
        ...(hra !== undefined ? { hra } : {}),
        ...(special !== undefined ? { special } : {}),
      }),
    ],
    time: { lopDays: lop },
  });
  const strategy: MidPeriodStrategy = pick(['apportion_wages', 'apportion_contributions']);
  const deductions: EmployeeInput['deductions'] = [];
  if (rand() < 0.4)
    deductions.push({
      code: 'loan1',
      amount: BigInt(int(0, 40000)) * 100n,
      type: 'loan',
      section: 'recovery',
    });
  if (rand() < 0.3)
    deductions.push({
      code: 'canteen',
      amount: BigInt(int(0, 3000)) * 100n,
      type: 'other',
      section: 'deduction',
      cooperative: rand() < 0.5,
    });
  return {
    ...base,
    statutory: {
      ...base.statutory,
      pf:
        rand() < 0.1
          ? null
          : {
              restrictToCeiling: rand() < 0.7,
              epsMember: rand() < 0.9,
              ageYears: int(20, 62),
              ...(rand() < 0.15 ? { voluntary: { percent: String(int(1, 10)) } } : {}),
            },
      esi: {
        coveredEarlierInPeriod: rand() < 0.2,
        isDisabled: rand() < 0.05,
        withinDisabilityWaiver: false,
      },
      professionalTax: { isWoman: rand() < 0.4, exempt: rand() < 0.05 },
      lwf: { applicable: rand() < 0.9 },
    },
    oneOffEarnings:
      rand() < 0.2
        ? [
            {
              code: 'bonus',
              amount: BigInt(int(1, 50)) * 100000n,
              category: 'statutory_bonus',
              taxable: true,
            },
          ]
        : [],
    deductions,
    carryForwards:
      rand() < 0.1
        ? [
            {
              code: 'adv0',
              amount: BigInt(int(1, 5000)) * 100n,
              type: 'carry_forward',
              reason: 'DEDUCTION_CAP',
              fromPeriod: '2026-01-01',
            },
          ]
        : [],
    tax: {
      ...base.tax,
      regime: pick(['new', 'old'] as const),
      ytdTaxableSalary: BigInt(basic) * 100n * BigInt(int(0, 11)),
      ytdTds: BigInt(int(0, 50000)) * 100n,
    },
    ytd: {
      professionalTax: BigInt(int(0, 2600)) * 100n,
      ptBasisGrossBefore: BigInt(basic * int(0, 5)) * 100n,
    },
    policy: {
      ...POLICY,
      proration: rand() < 0.7 ? { method: 'calendar_days' } : { method: 'fixed_days', days: 30 },
      midPeriod: { default: strategy },
    },
  };
}
