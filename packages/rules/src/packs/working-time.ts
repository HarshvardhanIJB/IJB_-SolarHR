/**
 * `working_hours` and `leave_statutory` — regime-aware, state-governed.
 *
 * new_code: OSH Code (country version). old_act: each state's Shops and Establishments Act
 * (state versions). Every seeded state's selector says old_act (status of state rules under the
 * OSH Code unclear — see SIGNOFF.md); there is no country old_act version, so a state without a
 * seeded S&E version fails with NO_RULE and blocks payroll.
 *
 * ALL state values below are ASSUMED (written from general knowledge of the Acts; no Act text
 * was read in the WP-31 session). They exist so the structure is complete and the consultant has
 * a concrete value to correct.
 */
import type { FieldValue, PackDefinition, Regime, Scope } from '../model';
import { prov, type FieldProvenance } from './provenance';
import {
  BASELINE,
  CODES_IN_FORCE,
  IN,
  count,
  formula,
  inState,
  seed,
  text,
  type Seeded,
} from './seed';

export const workingHoursPack: PackDefinition = {
  key: 'working_hours',
  label: 'Working hours and overtime',
  regimeAware: true,
  fields: [
    { name: 'daily_hours', kind: 'count' },
    { name: 'weekly_hours', kind: 'count' },
    { name: 'spread_over_hours', kind: 'count' },
    {
      name: 'overtime_multiplier',
      kind: 'count',
      label: 'Overtime pay as a multiple of the ordinary rate',
    },
    { name: 'overtime_limit_hours', kind: 'count' },
    { name: 'overtime_limit_period', kind: 'text', options: ['quarter', 'year', 'not_seeded'] },
    {
      name: 'overtime_day_divisor',
      kind: 'count',
      label: 'Days per month used to derive the hourly rate',
    },
    {
      name: 'overtime_pay',
      kind: 'formula',
      result: 'money',
      variables: [
        { name: 'ordinary_monthly_wage', type: 'money' },
        { name: 'overtime_hours', type: 'number' },
      ],
    },
  ],
};

export const leaveStatutoryPack: PackDefinition = {
  key: 'leave_statutory',
  label: 'Statutory leave',
  regimeAware: true,
  fields: [
    {
      name: 'eligibility_days_worked',
      kind: 'count',
      label: 'Days worked in the year before earned leave accrues',
    },
    {
      name: 'work_days_per_leave_day',
      kind: 'count',
      label: '1 day earned leave per this many days worked (0 = fixed entitlement)',
    },
    {
      name: 'fixed_annual_days',
      kind: 'count',
      label: 'Fixed earned leave after 12 months’ service (when not accrual-based)',
    },
    { name: 'carry_forward_cap', kind: 'count' },
    { name: 'casual_leave_days', kind: 'count' },
    { name: 'sick_leave_days', kind: 'count' },
    {
      name: 'annual_earned_leave',
      kind: 'formula',
      result: 'number',
      variables: [
        { name: 'days_worked', type: 'number' },
        { name: 'months_of_service', type: 'number' },
      ],
    },
  ],
};

const OVERTIME = formula(
  'round_rupee(ordinary_monthly_wage / working_hours.overtime_day_divisor / working_hours.daily_hours * working_hours.overtime_multiplier * overtime_hours)',
);
const EARNED = formula(
  'if(leave_statutory.work_days_per_leave_day > 0, if(days_worked >= leave_statutory.eligibility_days_worked, floor(days_worked / leave_statutory.work_days_per_leave_day), 0), if(months_of_service >= 12, leave_statutory.fixed_annual_days, 0))',
);

const assumed = (review: string, note?: string): FieldProvenance =>
  prov('assumed', ['modelKnowledge'], review, note);
const code = (review: string): FieldProvenance =>
  prov('assumed', ['catalogue', 'codesCommencement'], review);

interface Hours {
  daily: string;
  weekly: string;
  spread: string;
  multiplier: string;
  limit: string;
  period: 'quarter' | 'year' | 'not_seeded';
  act: string;
  note?: string;
}

function hoursVersion(
  scope: Scope,
  regime: Regime,
  from: string,
  h: Hours,
  p: (r: string, n?: string) => FieldProvenance,
): Seeded {
  const f = (v: FieldValue, review: string, note?: string) =>
    [v, p(`${h.act}: ${review}`, note)] as const;
  return seed({
    packKey: 'working_hours',
    scope,
    regime,
    effectiveFrom: from,
    changeNote: `${h.act}: working hours and overtime.`,
    fields: {
      daily_hours: f(count(h.daily), `confirm ${h.daily} hours a day.`),
      weekly_hours: f(count(h.weekly), `confirm ${h.weekly} hours a week.`),
      spread_over_hours: f(count(h.spread), `confirm spread-over ${h.spread} hours.`),
      overtime_multiplier: f(
        count(h.multiplier),
        `confirm overtime at ${h.multiplier}× the ordinary rate and whether managerial/supervisory staff are excluded.`,
      ),
      overtime_limit_hours: f(
        count(h.limit),
        `confirm the overtime limit (${h.limit} hours per ${h.period}).`,
        h.note,
      ),
      overtime_limit_period: f(text(h.period), 'confirm the period of the overtime limit.'),
      overtime_day_divisor: [
        count('26'),
        prov(
          'assumed',
          ['policy'],
          'Choose the days-per-month divisor for the hourly rate (26 seeded; some use 30 or actual days).',
        ),
      ],
      overtime_pay: [
        OVERTIME,
        prov(
          'assumed',
          ['catalogue'],
          'Formula only: monthly wage ÷ divisor ÷ daily hours × multiplier × hours, nearest rupee.',
        ),
      ],
    },
  });
}

interface Leave {
  eligibility: string;
  perDay: string;
  fixed: string;
  carry: string;
  casual: string;
  sick: string;
  act: string;
}

function leaveVersion(
  scope: Scope,
  regime: Regime,
  from: string,
  l: Leave,
  p: (r: string, n?: string) => FieldProvenance,
): Seeded {
  const f = (v: FieldValue, review: string) => [v, p(`${l.act}: ${review}`)] as const;
  return seed({
    packKey: 'leave_statutory',
    scope,
    regime,
    effectiveFrom: from,
    changeNote: `${l.act}: statutory leave.`,
    fields: {
      eligibility_days_worked: f(
        count(l.eligibility),
        `confirm earned leave needs ${l.eligibility} days worked.`,
      ),
      work_days_per_leave_day: f(
        count(l.perDay),
        l.perDay === '0'
          ? 'confirm earned leave is a fixed entitlement, not accrual per days worked.'
          : `confirm 1 day per ${l.perDay} days worked.`,
      ),
      fixed_annual_days: f(count(l.fixed), `confirm fixed entitlement ${l.fixed} days.`),
      carry_forward_cap: f(count(l.carry), `confirm carry-forward cap ${l.carry} days.`),
      casual_leave_days: f(count(l.casual), `confirm ${l.casual} casual leave days.`),
      sick_leave_days: f(count(l.sick), `confirm ${l.sick} sick leave days.`),
      annual_earned_leave: [
        EARNED,
        prov(
          'assumed',
          ['catalogue'],
          'Formula only: accrual per days worked after eligibility, or fixed days after 12 months.',
        ),
      ],
    },
  });
}

const STATE_HOURS: Record<string, Hours> = {
  MH: {
    daily: '9',
    weekly: '48',
    spread: '10.5',
    multiplier: '2',
    limit: '125',
    period: 'quarter',
    act: 'Maharashtra Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2017',
    note: 'A 2025 amendment raising daily hours / overtime limits was reported; not checked.',
  },
  GJ: {
    daily: '9',
    weekly: '48',
    spread: '12',
    multiplier: '2',
    limit: '125',
    period: 'quarter',
    act: 'Gujarat Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2019',
  },
  KA: {
    daily: '9',
    weekly: '48',
    spread: '12',
    multiplier: '2',
    limit: '0',
    period: 'not_seeded',
    act: 'Karnataka Shops and Commercial Establishments Act 1961',
  },
  TN: {
    daily: '8',
    weekly: '48',
    spread: '10',
    multiplier: '2',
    limit: '0',
    period: 'not_seeded',
    act: 'Tamil Nadu Shops and Establishments Act 1947',
  },
  DL: {
    daily: '9',
    weekly: '48',
    spread: '10.5',
    multiplier: '2',
    limit: '0',
    period: 'not_seeded',
    act: 'Delhi Shops and Establishments Act 1954',
  },
  RJ: {
    daily: '9',
    weekly: '48',
    spread: '12',
    multiplier: '2',
    limit: '0',
    period: 'not_seeded',
    act: 'Rajasthan Shops and Commercial Establishments Act 1958',
    note: 'Overtime multiplier (1.5× or 2×) not confirmed.',
  },
};

const STATE_LEAVE: Record<string, Leave> = {
  MH: {
    eligibility: '240',
    perDay: '20',
    fixed: '0',
    carry: '45',
    casual: '8',
    sick: '0',
    act: 'Maharashtra Shops and Establishments Act 2017',
  },
  GJ: {
    eligibility: '240',
    perDay: '20',
    fixed: '0',
    carry: '63',
    casual: '7',
    sick: '0',
    act: 'Gujarat Shops and Establishments Act 2019',
  },
  KA: {
    eligibility: '240',
    perDay: '20',
    fixed: '0',
    carry: '30',
    casual: '0',
    sick: '12',
    act: 'Karnataka Shops and Commercial Establishments Act 1961',
  },
  TN: {
    eligibility: '0',
    perDay: '0',
    fixed: '12',
    carry: '24',
    casual: '12',
    sick: '0',
    act: 'Tamil Nadu Shops and Establishments Act 1947',
  },
  DL: {
    eligibility: '0',
    perDay: '0',
    fixed: '15',
    carry: '45',
    casual: '12',
    sick: '0',
    act: 'Delhi Shops and Establishments Act 1954',
  },
  RJ: {
    eligibility: '240',
    perDay: '20',
    fixed: '0',
    carry: '30',
    casual: '0',
    sick: '0',
    act: 'Rajasthan Shops and Commercial Establishments Act 1958',
  },
};

export const workingHoursVersions: Seeded[] = [
  hoursVersion(
    IN,
    'new_code',
    CODES_IN_FORCE,
    {
      daily: '8',
      weekly: '48',
      spread: '10.5',
      multiplier: '2',
      limit: '0',
      period: 'not_seeded',
      act: 'OSH Code 2020 ss.25–27 and rules',
    },
    code,
  ),
  ...Object.entries(STATE_HOURS).map(([state, h]) =>
    hoursVersion(inState(state), 'old_act', BASELINE, h, assumed),
  ),
];

export const leaveStatutoryVersions: Seeded[] = [
  leaveVersion(
    IN,
    'new_code',
    CODES_IN_FORCE,
    {
      eligibility: '180',
      perDay: '20',
      fixed: '0',
      carry: '30',
      casual: '0',
      sick: '0',
      act: 'OSH Code 2020 s.32',
    },
    code,
  ),
  ...Object.entries(STATE_LEAVE).map(([state, l]) =>
    leaveVersion(inState(state), 'old_act', BASELINE, l, assumed),
  ),
];
