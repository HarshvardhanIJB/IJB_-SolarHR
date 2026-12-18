import type { RuleVersion } from '@solarhr/rules';
import { CATEGORY_DIMENSION, COUNTRY, GRADE_DIMENSION, POLICY_PACK } from './constants';

/*
 * INVENTED demo policy for the demo organisation: these numbers belong to no real company; they
 * exist so every screen has data. The company enters its own in the rules studio. Demo versions
 * are seeded approved, unverified, with source "demo", and replaced by new versions, never edited.
 */

export const DEMO_EFFECTIVE_FROM = '2026-04-01';
export const DEMO_SOURCE = 'demo';

export interface DemoCategory {
  code: string;
  name: string;
  perBill: number;
  perDay: number;
  perMonth: number;
  action: 'block' | 'exception';
  fileOver: number;
  originals: boolean;
  taxable: boolean;
  sortOrder: number;
}

/** Whole rupees. */
export const DEMO_CATEGORIES: readonly DemoCategory[] = [
  {
    code: 'LOCAL_TRAVEL',
    name: 'Local travel',
    perBill: 1500,
    perDay: 3000,
    perMonth: 20000,
    action: 'exception',
    fileOver: 200,
    originals: false,
    taxable: false,
    sortOrder: 10,
  },
  {
    code: 'MEALS',
    name: 'Meals',
    perBill: 1000,
    perDay: 2000,
    perMonth: 15000,
    action: 'exception',
    fileOver: 200,
    originals: false,
    taxable: true,
    sortOrder: 20,
  },
  {
    code: 'LODGING',
    name: 'Lodging',
    perBill: 6000,
    perDay: 6000,
    perMonth: 50000,
    action: 'exception',
    fileOver: 0,
    originals: true,
    taxable: false,
    sortOrder: 30,
  },
  {
    // Intercity fares of a trip (WP-42): the trip's own entitlement check limits them, so no per-bill limit here.
    code: 'FARE',
    name: 'Intercity fare',
    perBill: 0,
    perDay: 0,
    perMonth: 0,
    action: 'exception',
    fileOver: 0,
    originals: false,
    taxable: false,
    sortOrder: 35,
  },
  {
    code: 'FUEL',
    name: 'Fuel',
    perBill: 5000,
    perDay: 5000,
    perMonth: 40000,
    action: 'exception',
    fileOver: 0,
    originals: true,
    taxable: false,
    sortOrder: 40,
  },
  {
    code: 'COMMS',
    name: 'Phone and internet',
    perBill: 1000,
    perDay: 1000,
    perMonth: 3000,
    action: 'block',
    fileOver: 0,
    originals: false,
    taxable: false,
    sortOrder: 50,
  },
  {
    code: 'OFFICE',
    name: 'Office supplies',
    perBill: 3000,
    perDay: 5000,
    perMonth: 10000,
    action: 'block',
    fileOver: 0,
    originals: false,
    taxable: false,
    sortOrder: 60,
  },
  {
    code: 'MEDICAL',
    name: 'Medical (accident or emergency)',
    perBill: 100000,
    perDay: 0,
    perMonth: 0,
    action: 'exception',
    fileOver: 0,
    originals: true,
    taxable: false,
    sortOrder: 70,
  },
];

export const DEMO_PROJECTS = [
  { code: 'SITE-ALPHA', name: 'Demo Site Alpha (rooftop 2 MW)', sortOrder: 10 },
  { code: 'SITE-BETA', name: 'Demo Site Beta (ground mount 5 MW)', sortOrder: 20 },
] as const;
export const DEMO_COST_CENTRES = [
  { code: 'CC-OPS', name: 'Operations', sortOrder: 10 },
  { code: 'CC-SALES', name: 'Sales', sortOrder: 20 },
  { code: 'CC-ADMIN', name: 'Administration', sortOrder: 30 },
] as const;

/** The demo seniority of a grade code: L1..L9 as 1..9, the top grade 0. */
function level(code: string): number {
  const m = /^L(\d+)$/.exec(code);
  return m ? Number(m[1]) : 0;
}

/** Senior grades may claim more. */
const multiplier = (n: number): number => (n <= 3 ? 2 : 1);

type Row = { keys: string[]; value: string };
type Table = {
  kind: 'lookup';
  dimensions: string[];
  result: 'money' | 'boolean' | 'text';
  rows: Row[];
  default: string;
};

const paise = (rupees: number) => String(BigInt(rupees) * 100n);

export function demoPolicyVersion(
  gradeCodes: readonly string[],
  categories: readonly DemoCategory[] = DEMO_CATEGORIES,
): RuleVersion {
  const grades = gradeCodes.map((code) => ({ code, n: level(code) }));
  const table = (
    result: Table['result'],
    value: (n: number, c: DemoCategory) => string,
    defaultValue: string,
  ): Table => ({
    kind: 'lookup',
    dimensions: [GRADE_DIMENSION, CATEGORY_DIMENSION],
    result,
    rows: grades.flatMap(({ code, n }) =>
      categories.map((c): Row => ({ keys: [code, c.code], value: value(n, c) })),
    ),
    default: defaultValue,
  });
  const limit = (pick: (c: DemoCategory) => number) => (n: number, c: DemoCategory) =>
    paise(pick(c) * multiplier(n));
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
      allowed: table('boolean', () => 'true', 'true'),
      // The fallback for a grade without its own row: the most careful (junior) limits are in the rows above.
      limit_per_bill: table(
        'money',
        limit((c) => c.perBill),
        paise(1000),
      ),
      limit_per_day: table(
        'money',
        limit((c) => c.perDay),
        paise(2000),
      ),
      limit_per_month: table(
        'money',
        limit((c) => c.perMonth),
        paise(10000),
      ),
      over_limit_action: table('text', (_n, c) => c.action, 'exception'),
      file_required_over: table('money', (_n, c) => paise(c.fileOver), paise(200)),
      originals_required: table('boolean', (_n, c) => String(c.originals), 'false'),
      taxable_when_reimbursed: table('boolean', (_n, c) => String(c.taxable), 'false'),
      claim_window_days: { kind: 'count', value: '60' },
      claim_window_action: { kind: 'text', value: 'exception' },
      finance_approval_above: { kind: 'money', paise: paise(5000) },
      director_approval_above: { kind: 'money', paise: paise(100000) },
    },
  } as RuleVersion;
}
