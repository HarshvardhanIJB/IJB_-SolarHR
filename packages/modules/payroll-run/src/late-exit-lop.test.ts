import { describe, expect, it } from 'vitest';
import {
  computeEmployee,
  salaryTaxCalculator,
  type EmployeeResult,
  type PayrollPolicy,
  type SalaryVersion,
  type StatutorySettings,
} from '@solarhr/payroll';
import { computePayableDays, type PayableFigures } from '@solarhr/module-period-close/pure';
import { statutoryBook } from '@solarhr/rules/packs';
import { timeFactsOf, type RunEnv } from './gather';
import { assembleInput, endedMark, endedOnLastDay, lossAfter, type RecordedDays } from './pure';

/*
 * An exit recorded after the month's attendance closed. The close counts loss of pay on the days
 * the person was employed as the employment stood then, so days after the last working day are in
 * its total. Through the real functions: the close's day count, the rule that ends the record on
 * the last day, the run's reading of it, the assembly and the engine. An invented person on ₹30,000
 * a month (basic only), November 2026, last working day 10 November. Worked by hand: ₹1,000 a day.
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

const day = (n: number) => `2026-11-${String(n).padStart(2, '0')}`;
const span = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => day(from + i));
/** Sundays of November 2026, the only days off. */
const SUNDAYS = [1, 8, 15, 22, 29].map(day);

/** The close record of November, with the employment's end as it stood when the period closed. */
function close(absent: readonly string[], endKnown: string | null, netted: readonly string[] = []) {
  return computePayableDays({
    period: NOVEMBER,
    employment: { from: '2024-01-01', to: endKnown },
    workingDays: span(1, 30).map((date) => ({ date, working: !SUNDAYS.includes(date) })),
    lop: {
      entries: absent.map((workDate) => ({ id: workDate, workDate, milliDays: 1000 })),
      reversals: netted.map((date) => ({
        id: `back-${date}`,
        originalWorkDate: date,
        effectiveOn: NOVEMBER.to,
        milliDays: 1000,
      })),
    },
    lateLop: [],
    periodStartOf: () => NOVEMBER.from,
  });
}

const counts = (f: PayableFigures): RecordedDays => ({
  daysEmployed: f.daysEmployedMilli,
  workingDaysEmployed: f.workingDaysEmployedMilli,
  lop: f.lopMilli,
  paidDays: f.paidDaysMilli,
});

/** That record read once the last working day is known; `takenBack`: days corrected after the close. */
function ended(
  absent: readonly string[],
  record: PayableFigures,
  takenBack: readonly string[] = [],
) {
  const dated = (date: string, id = date) => ({ id, date, milliDays: 1000 });
  return endedOnLastDay(counts(record), {
    daysMilli: 20_000,
    lossMilli: lossAfter(
      LAST_DAY,
      record.employedTo,
      absent.map((date) => dated(date)),
      [
        ...record.nettedReversalIds.map((id) => dated(id.replace('back-', ''), id)),
        ...takenBack.map((date) => dated(date, `later-${date}`)),
      ],
      new Set(record.nettedReversalIds),
    ),
  });
}

/** November's pay from a record's day counts. */
async function november(milli: RecordedDays): Promise<EmployeeResult> {
  const env = {
    attendance: {
      aligned: true,
      payPeriodFromOf: async () => null,
      payable: {
        people: [
          {
            personId: 'p1',
            milli: { ...milli, workingDaysInPeriod: 25_000 },
            lateLop: [],
            earlierReversals: [],
            overtimeMinutes: 0,
            holidayWorkExtraPay: [],
          },
        ],
      },
    },
  } as unknown as RunEnv;
  // The counts are ended already where the test asks for it: nothing is read from a database.
  const { time } = await timeFactsOf(undefined as never, env, { personId: 'p1', exitDate: null });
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
const payable = (r: EmployeeResult) => r.facts.time?.payableDays;

describe('an exit recorded after the attendance closed', () => {
  it('pays the ten days worked, ₹10,000, where the record as closed paid nothing', async () => {
    const absent = span(11, 30);
    const record = close(absent, null);
    // As closed: 10 days employed less 20 days of loss of pay.
    expect(basic(await november(counts(record)))).toBe(0n);
    expect(basic(await november(ended(absent, record)))).toBe(10_000_00n);
  });

  it('comes to the record a close that knew the exit would have made', () => {
    // Every working day after the 10th is loss of pay; the three Sundays are not.
    const absent = span(11, 30).filter((date) => !SUNDAYS.includes(date));
    const late = close(absent, null);
    expect(late.paidDaysMilli).toBe(13_000);
    expect(ended(absent, late)).toEqual(counts(close(absent, LAST_DAY)));
    expect(ended(absent, late).paidDays).toBe(10_000);
  });

  it('pays all the days worked when only the last days of the month were recorded, too', async () => {
    // Loss of pay on 26 to 30 November alone: the record as closed took five of the ten days.
    const absent = span(26, 30);
    const record = close(absent, null);
    expect(basic(await november(counts(record)))).toBe(5_000_00n);
    expect(basic(await november(ended(absent, record)))).toBe(10_000_00n);
  });

  it('keeps loss of pay before the last day: absent the 3rd to the 5th, seven days, ₹7,000', async () => {
    const absent = [...span(3, 5), ...span(11, 30)];
    const result = await november(ended(absent, close(absent, null)));
    expect(payable(result)).toBe('7');
    expect(basic(result)).toBe(7_000_00n);
  });

  it('takes out only what the record holds: a day given back after the close costs nothing', () => {
    const absent = span(11, 30);
    // The 15th given back before the close is out of the record's total already.
    const before = close(absent, null, [day(15)]);
    expect(before.lopMilli).toBe(19_000);
    expect(ended(absent, before)).toMatchObject({ lop: 0, paidDays: 10_000 });
    // Given back after it, the 15th is still in the total and goes with the other nineteen.
    const after = close(absent, null);
    expect(ended(absent, after, [day(15)])).toMatchObject({ lop: 0, paidDays: 10_000 });
  });
});

describe('the mark in what a run or a preview hashes of a person', () => {
  it('is there only for a job that ends before the attendance period does', () => {
    expect(endedMark('2026-11-10', '2026-11-30')).toEqual({ ended: true });
    expect(endedMark('2026-11-30', '2026-11-30')).toEqual({});
    expect(endedMark('2026-12-04', '2026-11-30')).toEqual({});
    // Nobody else's hash changes: nothing at all is added for them.
    expect(Object.keys(endedMark(null, '2026-11-30'))).toEqual([]);
    expect(Object.keys(endedMark('2026-11-10', null))).toEqual([]);
  });
});
