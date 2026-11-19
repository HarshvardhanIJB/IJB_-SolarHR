/**
 * ============================================================================================
 *  INVENTED TEST FIXTURES — NOT STATUTORY VALUES.
 *  Every rate, ceiling, slab, limit and date below is made up for tests. None of them is, or
 *  approximates on purpose, any real Indian statutory or company value. Pack keys are prefixed
 *  `demo_` so they can never be mistaken for the real packs seeded by WP-31.
 * ============================================================================================
 */
import type { PackDefinition, RuleVersion, Scope } from '../model';

export const IN: Scope = { country: 'IN' };
const SOURCE = 'INVENTED test fixture — not a statutory value';

type VersionInput = Partial<RuleVersion> &
  Pick<RuleVersion, 'id' | 'packKey' | 'effectiveFrom' | 'values'>;

export function version(input: VersionInput): RuleVersion {
  return {
    scope: IN,
    status: 'approved',
    verified: false,
    source: SOURCE,
    changeNote: 'Invented for tests.',
    ...input,
  };
}

export const money = (paise: number | string) => ({ kind: 'money' as const, paise: String(paise) });
export const rate = (percent: string) => ({ kind: 'rate' as const, percent });
export const count = (value: string) => ({ kind: 'count' as const, value });
export const text = (value: string) => ({ kind: 'text' as const, value });

// ------------------------------------------------------------------ packs

/** Invented contribution fund (stands in for a PF-like contribution with a wage ceiling). */
export const demoFund: PackDefinition = {
  key: 'demo_fund',
  label: 'Demo contribution fund (INVENTED)',
  regimeAware: false,
  fields: [
    { name: 'employee_rate', kind: 'rate' },
    { name: 'employer_rate', kind: 'rate' },
    { name: 'wage_ceiling', kind: 'money' },
  ],
};

/** Invented wage definition that differs under the old Act and the new Code. */
export const demoWageDef: PackDefinition = {
  key: 'demo_wage_def',
  label: 'Demo wage definition (INVENTED)',
  regimeAware: true,
  fields: [{ name: 'basic_share', kind: 'rate' }],
};

/** Invented monthly professional-tax-like slabs with a February override. */
export const demoProfTax: PackDefinition = {
  key: 'demo_prof_tax',
  label: 'Demo professional tax (INVENTED)',
  regimeAware: false,
  fields: [{ name: 'monthly', kind: 'slabs', mode: 'flat', basis: 'money', result: 'money' }],
};

export const demoIncentive: PackDefinition = {
  key: 'demo_incentive',
  label: 'Demo sales incentive (INVENTED)',
  regimeAware: false,
  fields: [{ name: 'tiers', kind: 'slabs', mode: 'progressive', basis: 'money', result: 'rate' }],
};

export const demoExpense: PackDefinition = {
  key: 'demo_expense',
  label: 'Demo expense limits (INVENTED)',
  regimeAware: false,
  fields: [
    {
      name: 'hotel_per_night',
      kind: 'lookup',
      dimensions: ['grade', 'city_tier'],
      result: 'money',
    },
  ],
};

export const demoApproval: PackDefinition = {
  key: 'demo_approval',
  label: 'Demo approval limits (INVENTED)',
  regimeAware: false,
  fields: [{ name: 'limit', kind: 'lookup', dimensions: ['role'], result: 'money' }],
};

export const demoAttendance: PackDefinition = {
  key: 'demo_attendance',
  label: 'Demo attendance policy (INVENTED)',
  regimeAware: false,
  fields: [
    { name: 'grace_minutes', kind: 'count' },
    { name: 'late_marks_per_half_day', kind: 'count' },
  ],
};

export const demoLeave: PackDefinition = {
  key: 'demo_leave',
  label: 'Demo leave accrual (INVENTED)',
  regimeAware: false,
  fields: [
    { name: 'days_per_year', kind: 'count' },
    {
      name: 'monthly_accrual',
      kind: 'formula',
      result: 'number',
      variables: [
        { name: 'days_worked', type: 'number' },
        { name: 'days_in_period', type: 'number' },
      ],
    },
  ],
};

export const demoCalendar: PackDefinition = {
  key: 'demo_calendar',
  label: 'Demo compliance calendar (INVENTED)',
  regimeAware: false,
  fields: [{ name: 'due', kind: 'calendar' }],
};

export const demoScope: PackDefinition = {
  key: 'demo_scope',
  label: 'Demo scope probe (INVENTED)',
  regimeAware: false,
  fields: [{ name: 'label', kind: 'text' }],
};

export const demoSalary: PackDefinition = {
  key: 'demo_salary',
  label: 'Demo salary structure (INVENTED)',
  regimeAware: false,
  fields: [
    {
      name: 'components',
      kind: 'components',
      variables: [
        { name: 'ctc_monthly', type: 'money' },
        { name: 'city_tier', type: 'text' },
      ],
    },
  ],
};

export const ALL_PACKS: PackDefinition[] = [
  demoFund,
  demoWageDef,
  demoProfTax,
  demoIncentive,
  demoExpense,
  demoApproval,
  demoAttendance,
  demoLeave,
  demoCalendar,
  demoScope,
  demoSalary,
];

// ------------------------------------------------------------------ versions (all INVENTED)

export const fundV1 = version({
  id: 'demo_fund.2025',
  packKey: 'demo_fund',
  effectiveFrom: '2025-01-01',
  effectiveTo: '2026-03-31',
  values: { employee_rate: rate('11'), employer_rate: rate('11'), wage_ceiling: money(1_400_000) },
});
export const fundV2 = version({
  id: 'demo_fund.2026',
  packKey: 'demo_fund',
  effectiveFrom: '2026-04-01',
  values: {
    employee_rate: rate('11.5'),
    employer_rate: rate('11.5'),
    wage_ceiling: money(1_650_000),
  },
});

export const wageOld = version({
  id: 'demo_wage_def.old',
  packKey: 'demo_wage_def',
  regime: 'old_act',
  effectiveFrom: '2020-01-01',
  values: { basic_share: rate('40') },
});
export const wageNew = version({
  id: 'demo_wage_def.new',
  packKey: 'demo_wage_def',
  regime: 'new_code',
  effectiveFrom: '2025-11-01',
  values: { basic_share: rate('55') },
});
/** Country default: old Act throughout. */
export const regimeIN = version({
  id: 'demo_wage_def.regime.IN',
  packKey: 'demo_wage_def:regime',
  effectiveFrom: '2020-01-01',
  values: { regime: text('old_act') },
});
/** One invented state switches to the new Code from 2026-04-01. */
export const regimeMH = version({
  id: 'demo_wage_def.regime.MH',
  packKey: 'demo_wage_def:regime',
  scope: { country: 'IN', state: 'MH' },
  effectiveFrom: '2026-04-01',
  values: { regime: text('new_code') },
});

export const profTaxV1 = version({
  id: 'demo_prof_tax.2025',
  packKey: 'demo_prof_tax',
  effectiveFrom: '2025-01-01',
  values: {
    monthly: {
      kind: 'slabs',
      mode: 'flat',
      basis: 'money',
      result: 'money',
      rows: [
        { upTo: '800000', value: '0' },
        { upTo: '1100000', value: '15000' },
        { upTo: null, value: '21000', monthOverrides: [{ month: 2, value: '31000' }] },
      ],
    },
  },
});

export const incentiveV1 = version({
  id: 'demo_incentive.2025',
  packKey: 'demo_incentive',
  effectiveFrom: '2025-01-01',
  values: {
    tiers: {
      kind: 'slabs',
      mode: 'progressive',
      basis: 'money',
      result: 'rate',
      rows: [
        { upTo: '10000000', value: '0' },
        { upTo: '50000000', value: '1.5' },
        { upTo: null, value: '2.25', monthOverrides: [{ month: 3, value: '3' }] },
      ],
    },
  },
});

export const expenseV1 = version({
  id: 'demo_expense.2025',
  packKey: 'demo_expense',
  effectiveFrom: '2025-01-01',
  values: {
    hotel_per_night: {
      kind: 'lookup',
      dimensions: ['grade', 'city_tier'],
      result: 'money',
      rows: [
        { keys: ['G1', 'X'], value: '310000' },
        { keys: ['G1', 'Y'], value: '230000' },
        { keys: ['G2', 'X'], value: '520000' },
      ],
      default: '170000',
    },
  },
});

export const approvalV1 = version({
  id: 'demo_approval.2025',
  packKey: 'demo_approval',
  effectiveFrom: '2025-01-01',
  values: {
    limit: {
      kind: 'lookup',
      dimensions: ['role'],
      result: 'money',
      rows: [
        { keys: ['manager'], value: '2500000' },
        { keys: ['director'], value: '25000000' },
      ],
    },
  },
});

/** Attendance with a deliberate gap in June 2026. */
export const attendanceV1 = version({
  id: 'demo_attendance.q1',
  packKey: 'demo_attendance',
  effectiveFrom: '2026-01-01',
  effectiveTo: '2026-03-31',
  values: { grace_minutes: count('12'), late_marks_per_half_day: count('3') },
});
export const attendanceV2 = version({
  id: 'demo_attendance.q2',
  packKey: 'demo_attendance',
  effectiveFrom: '2026-04-01',
  effectiveTo: '2026-05-31',
  values: { grace_minutes: count('9'), late_marks_per_half_day: count('3') },
});
export const attendanceV3 = version({
  id: 'demo_attendance.h2',
  packKey: 'demo_attendance',
  effectiveFrom: '2026-07-01',
  values: { grace_minutes: count('7'), late_marks_per_half_day: count('4') },
});

export const leaveV1 = version({
  id: 'demo_leave.2025',
  packKey: 'demo_leave',
  effectiveFrom: '2025-01-01',
  values: {
    days_per_year: count('17'),
    monthly_accrual: {
      kind: 'formula',
      source: 'round(demo_leave.days_per_year / 12 * days_worked / days_in_period, 2)',
    },
  },
});

export const calendarV1 = version({
  id: 'demo_calendar.2025',
  packKey: 'demo_calendar',
  effectiveFrom: '2025-01-01',
  values: {
    due: {
      kind: 'calendar',
      entries: [
        { id: 'fund_payment', label: 'Demo fund payment', day: 17, monthOffset: 1 },
        {
          id: 'tax_deposit',
          label: 'Demo tax deposit',
          day: 9,
          monthOffset: 1,
          overrides: [{ month: 3, day: 'last', monthOffset: 1 }],
        },
        {
          id: 'quarterly_return',
          label: 'Demo quarterly return',
          months: [3, 6, 9, 12],
          day: 31,
          monthOffset: 1,
        },
      ],
    },
  },
});

/** One version per scope combination, labelled with the levels it names. */
export const scopeVersions: RuleVersion[] = (
  [
    [{}, 'country'],
    [{ state: 'MH' }, 'state'],
    [{ entity: 'E1' }, 'entity'],
    [{ grade: 'G1' }, 'grade'],
    [{ state: 'MH', entity: 'E1' }, 'state+entity'],
    [{ state: 'MH', grade: 'G1' }, 'state+grade'],
    [{ entity: 'E1', grade: 'G1' }, 'entity+grade'],
    [{ state: 'MH', entity: 'E1', grade: 'G1' }, 'state+entity+grade'],
  ] as const
).map(([extra, label]) =>
  version({
    id: `demo_scope.${label.replaceAll('+', '-')}`,
    packKey: 'demo_scope',
    scope: { country: 'IN', ...extra },
    effectiveFrom: '2025-01-01',
    values: { label: text(label) },
  }),
);

/** Invented salary structure used by the worked example. */
export const salaryV1 = version({
  id: 'demo_salary.2025',
  packKey: 'demo_salary',
  effectiveFrom: '2025-01-01',
  values: {
    components: {
      kind: 'components',
      components: [
        {
          name: 'basic',
          label: 'Basic',
          formula: 'round_rupee(ctc_monthly * demo_wage_def.basic_share)',
        },
        {
          name: 'hra',
          label: 'House rent allowance',
          formula: 'round_rupee(basic * if(city_tier == "X", 50%, 40%))',
        },
        { name: 'fund_wage', label: 'Fund wage', formula: 'min(basic, demo_fund.wage_ceiling)' },
        {
          name: 'employer_fund',
          label: 'Employer fund contribution',
          formula: 'round_rupee(fund_wage * demo_fund.employer_rate)',
        },
        {
          name: 'special',
          label: 'Special allowance',
          formula: 'max(ctc_monthly - basic - hra - employer_fund, ₹0)',
        },
        { name: 'gross', label: 'Gross', formula: 'basic + hra + special' },
        {
          name: 'employee_fund',
          label: 'Employee fund contribution',
          formula: 'round_rupee(fund_wage * demo_fund.employee_rate)',
          eligibility: 'basic > ₹0',
        },
        {
          name: 'prof_tax',
          label: 'Professional tax',
          formula: 'slab(demo_prof_tax.monthly, gross)',
        },
        { name: 'net', label: 'Net pay', formula: 'gross - employee_fund - prof_tax' },
      ],
    },
  },
});

export const ALL_VERSIONS: RuleVersion[] = [
  fundV1,
  fundV2,
  wageOld,
  wageNew,
  regimeIN,
  regimeMH,
  profTaxV1,
  incentiveV1,
  expenseV1,
  approvalV1,
  attendanceV1,
  attendanceV2,
  attendanceV3,
  leaveV1,
  calendarV1,
  ...scopeVersions,
  salaryV1,
];
