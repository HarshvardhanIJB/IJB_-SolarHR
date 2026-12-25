import { describe, expect, it } from 'vitest';
import {
  computeEmployee,
  salaryTaxCalculator,
  type EmployeeResult,
  type PayrollPolicy,
  type SalaryVersion,
  type StatutorySettings,
} from '@solarhr/payroll';
import { computePayableDays } from '@solarhr/module-period-close/pure';
import { statutoryBook } from '@solarhr/rules/packs';
import { timeFactsOf, type RunEnv } from './gather';
import { assembleInput } from './pure';

/*
 * An exit recorded after the month's attendance snapshot was closed. The close counts loss of pay
 * only on days the person was employed, as the employment stood then; the snapshot keeps the total,
 * not the days. When the last working day is recorded later, the engine prorates the month to that
 * day and also takes off the whole total, days after the last working day included. Through the real
 * functions: the close's day count, the run's reading of it, the assembly and the engine. An
 * invented person on ₹30,000 a month (basic only), November 2026, last working day 10 November, loss
 * of pay on 11 to 30 November: 10 of 30 days worked, ₹10,000 due.
 */

const NOVEMBER = { from: '2026-11-01', to: '2026-11-30' };
const LAST_DAY = '2026-11-10';
const book = statutoryBook();
const salary: SalaryVersion = {
  effectiveFrom: '2024-01-01',
  components: [
    {
      name: 'basic',
      formula: '₹30000',
      pay: { category: 'basic', prorate: true, taxable: true },
    },
  ],
  variables: {},
};
const policy: PayrollPolicy = {
  proration: { method: 'calendar_days' },
  formulas: {
    prorate: 'round_rupee(full_amount * payable_days / basis_days)',
    apportion: 'round_rupee(amount * part_days / total_days)',
    averageDailyWage: 'round_up_rupee(wage / days)',
    tdsInstalment: 'round_rupee(remaining_tax / remaining_periods)',
  },
  recoveryPriority: [],
};
const statutory: StatutorySettings = {
  pf: null,
  esi: { coveredEarlierInPeriod: false, isDisabled: false, withinDisabilityWaiver: false },
  professionalTax: { isWoman: false, exempt: true },
  lwf: { applicable: false },
  minimumWage: null,
};

const days = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);

/** November's pay when the exit was, or was not yet, on record as the attendance closed. */
async function november(exitKnownAtClose: boolean): Promise<EmployeeResult> {
  const figures = computePayableDays({
    period: NOVEMBER,
    employment: { from: '2024-01-01', to: exitKnownAtClose ? LAST_DAY : null },
    workingDays: days.map((date) => ({ date, working: true })),
    lop: {
      entries: days
        .filter((date) => date > LAST_DAY)
        .map((workDate) => ({ id: workDate, workDate, milliDays: 1000 })),
      reversals: [],
    },
    lateLop: [],
    periodStartOf: () => NOVEMBER.from,
  });
  // The snapshot's row as the run reads it.
  const env = {
    attendance: {
      aligned: true,
      payPeriodFromOf: async () => null,
      payable: {
        people: [
          {
            personId: 'p1',
            employedFrom: figures.employedFrom,
            employedTo: figures.employedTo,
            milli: {
              lop: figures.lopMilli,
              workingDaysInPeriod: figures.workingDaysInPeriodMilli,
              workingDaysEmployed: figures.workingDaysEmployedMilli,
            },
            lateLop: [],
            earlierReversals: [],
            overtimeMinutes: 0,
            holidayWorkExtraPay: [],
          },
        ],
      },
    },
  } as unknown as RunEnv;
  const { time } = await timeFactsOf(env, { periodTo: NOVEMBER.to }, 'p1');
  const { input } = assembleInput({
    mode: 'full',
    period: { ...NOVEMBER, payDate: NOVEMBER.to },
    employeeId: 'e1',
    joiningDate: '2024-01-01',
    exitDate: LAST_DAY,
    scope: { country: 'IN', state: 'MH', entity: 'ACME' },
    salary: [salary],
    salaryRange: [salary],
    statutory,
    time,
    policy,
    tax: {
      regime: 'new',
      ageBand: 'below_60',
      resident: true,
      taxYear: '2026-27',
      claims: {},
      previousEmployers: [],
    },
    taxYear: { start: '2026-04-01', end: '2027-03-31' },
    esiPeriodNumber: '2',
    earlier: [],
    oneOffEarnings: [],
    deductions: [],
    skipMonthlyLevies: true,
  });
  return computeEmployee(book, input, { taxCalculator: salaryTaxCalculator });
}

const basic = (r: EmployeeResult) => r.lines.find((l) => l.code === 'earning.basic')?.amount;

describe('loss of pay after the last working day', () => {
  it('exit on record when the attendance closed: the ten days worked are paid, ₹10,000', async () => {
    expect(basic(await november(true))).toBe(10_000_00n);
  });

  it('exit recorded after the attendance closed: the ten days worked are still paid, ₹10,000', async () => {
    expect(basic(await november(false))).toBe(10_000_00n);
  });
});
