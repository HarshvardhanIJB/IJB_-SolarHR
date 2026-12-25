import type { RuleVersion } from '@solarhr/rules';
import { COUNTRY, POLICY_PACK } from './constants';

/*
 * INVENTED demo policy for the demo organisation: these numbers belong to no real company; they
 * exist so every screen has data. The company enters its own in the rules studio. Demo versions
 * are seeded approved, unverified, with source "demo", and are replaced by new versions, never edited.
 */

export const DEMO_EFFECTIVE_FROM = '2026-01-01';
export const DEMO_SOURCE = 'demo';

/** The demo leave types: code, name, category, properties. */
export interface DemoLeaveType {
  code: string;
  name: string;
  category: string;
  paid: boolean;
  halfDaysAllowed: boolean;
  documentAfterDays: number | null;
  accrues: boolean;
  eligibleGender: 'female' | 'male' | null;
  eligibleEmploymentTypes: string[];
  sortOrder: number;
}

export const DEMO_LEAVE_TYPES: readonly DemoLeaveType[] = [
  {
    code: 'EL',
    name: 'Earned leave',
    category: 'earned',
    paid: true,
    halfDaysAllowed: true,
    documentAfterDays: null,
    accrues: true,
    eligibleGender: null,
    eligibleEmploymentTypes: [],
    sortOrder: 10,
  },
  {
    code: 'CL',
    name: 'Casual leave',
    category: 'casual',
    paid: true,
    halfDaysAllowed: true,
    documentAfterDays: null,
    accrues: true,
    eligibleGender: null,
    eligibleEmploymentTypes: [],
    sortOrder: 20,
  },
  {
    code: 'SL',
    name: 'Sick leave',
    category: 'sick',
    paid: true,
    halfDaysAllowed: true,
    documentAfterDays: 2,
    accrues: true,
    eligibleGender: null,
    eligibleEmploymentTypes: [],
    sortOrder: 30,
  },
  {
    code: 'CO',
    name: 'Compensatory off',
    category: 'comp_off',
    paid: true,
    halfDaysAllowed: false,
    documentAfterDays: null,
    accrues: false,
    eligibleGender: null,
    eligibleEmploymentTypes: [],
    sortOrder: 40,
  },
  {
    code: 'OH',
    name: 'Optional holiday',
    category: 'optional_holiday',
    paid: true,
    halfDaysAllowed: false,
    documentAfterDays: null,
    accrues: true,
    eligibleGender: null,
    eligibleEmploymentTypes: [],
    sortOrder: 50,
  },
  {
    code: 'LOP',
    name: 'Unpaid leave',
    category: 'unpaid',
    paid: false,
    halfDaysAllowed: true,
    documentAfterDays: null,
    accrues: false,
    eligibleGender: null,
    eligibleEmploymentTypes: [],
    sortOrder: 60,
  },
  {
    code: 'ML',
    name: 'Maternity leave',
    category: 'maternity',
    paid: true,
    halfDaysAllowed: false,
    documentAfterDays: 0,
    accrues: false,
    eligibleGender: 'female',
    eligibleEmploymentTypes: [],
    sortOrder: 70,
  },
  {
    code: 'PL',
    name: 'Paternity leave',
    category: 'paternity',
    paid: true,
    halfDaysAllowed: false,
    documentAfterDays: 0,
    accrues: false,
    eligibleGender: 'male',
    eligibleEmploymentTypes: [],
    sortOrder: 80,
  },
  {
    code: 'BL',
    name: 'Bereavement leave',
    category: 'bereavement',
    paid: true,
    halfDaysAllowed: false,
    documentAfterDays: null,
    accrues: false,
    eligibleGender: null,
    eligibleEmploymentTypes: [],
    sortOrder: 90,
  },
];

/** The demo seniority of a grade code: L1..L9 as 1..9, the top grade 0. */
function level(code: string): number {
  const m = /^L(\d+)$/.exec(code);
  return m ? Number(m[1]) : 0;
}

type Row = { keys: string[]; value: string };
type Table = {
  kind: 'lookup';
  dimensions: string[];
  result: 'count' | 'boolean' | 'text';
  rows: Row[];
  default: string;
};

/** Per leave category, the invented annual days (more for senior grades on earned leave). */
function annual(category: string, n: number): string {
  switch (category) {
    case 'earned':
      return n <= 3 ? '24' : '18';
    case 'casual':
      return '8';
    case 'sick':
      return '8';
    case 'optional_holiday':
      return '2';
    default:
      return '0';
  }
}

export function demoPolicyVersion(
  gradeCodes: readonly string[],
  types: readonly { code: string; category: string; accrues: boolean }[] = DEMO_LEAVE_TYPES,
): RuleVersion {
  const grades = gradeCodes.map((code) => ({ code, n: level(code) }));
  const table = (
    result: 'count' | 'boolean' | 'text',
    value: (n: number, type: { code: string; category: string; accrues: boolean }) => string,
    defaultValue: string,
  ): Table => ({
    kind: 'lookup',
    dimensions: ['grade', 'leave_type'],
    result,
    rows: grades.flatMap(({ code, n }) =>
      types.map((type): Row => ({ keys: [code, type.code], value: value(n, type) })),
    ),
    default: defaultValue,
  });
  /** Rows for a type the demo adds later (leave by days worked), which is credited by the quarter. */
  const quarterly = (of: Table): Table => ({
    ...of,
    rows: [
      ...of.rows,
      ...grades.map(({ code }): Row => ({ keys: [code, 'WD'], value: 'quarterly' })),
    ],
  });
  const yearly = new Set(['optional_holiday']);
  const checked = new Set(['earned', 'casual', 'sick', 'comp_off', 'optional_holiday']);
  const longest: Record<string, string> = {
    casual: '3',
    maternity: '182',
    paternity: '10',
    bereavement: '5',
  };
  return {
    id: `${POLICY_PACK}:demo:1`,
    packKey: POLICY_PACK,
    effectiveFrom: DEMO_EFFECTIVE_FROM,
    scope: { country: COUNTRY },
    status: 'approved',
    verified: false,
    source: DEMO_SOURCE,
    changeNote: 'Invented demo values.',
    values: {
      eligible: table('boolean', () => 'true', 'true'),
      annual_days: table('count', (n, t) => annual(t.category, n), '0'),
      accrual_frequency: quarterly(
        table(
          'text',
          (_n, t) => (t.accrues && !yearly.has(t.category) ? 'monthly' : 'yearly'),
          'monthly',
        ),
      ),
      proration: table(
        'text',
        (_n, t) => (yearly.has(t.category) ? 'full_period_only' : 'daily'),
        'daily',
      ),
      min_service_days: table('count', (_n, t) => (t.category === 'earned' ? '90' : '0'), '0'),
      rounding: table('text', () => 'nearest_half', 'nearest_half'),
      balance_cap_days: table('count', (_n, t) => (t.category === 'earned' ? '45' : '0'), '0'),
      balance_check: table('boolean', (_n, t) => String(checked.has(t.category)), 'false'),
      skip_weekly_offs: table('boolean', () => 'true', 'true'),
      skip_holidays: table('boolean', () => 'true', 'true'),
      max_consecutive_days: table('count', (_n, t) => longest[t.category] ?? '0', '0'),
      backdate_days: table('count', () => '7', '7'),
      comp_off_validity_days: table('count', () => '60', '60'),
      comp_off_notice_days: table('count', () => '7', '7'),
    },
  } as RuleVersion;
}
