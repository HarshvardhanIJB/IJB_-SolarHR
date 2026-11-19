/** Invented employees and policy for payroll tests. No real person, salary or company value. */
import type {
  EmployeeInput,
  EmployeeResult,
  PayrollPolicy,
  PeriodInput,
  SalaryVersion,
} from '../../index';

export const POLICY: PayrollPolicy = {
  proration: { method: 'calendar_days' },
  formulas: {
    prorate: 'round_rupee(full_amount * payable_days / basis_days)',
    apportion: 'round_paise(amount * part_days / total_days)',
    averageDailyWage: 'round_paise(wage / days)',
    tdsInstalment: 'round_rupee(remaining_tax / remaining_periods)',
    voluntaryPf: 'round_rupee(contribution_wage * vpf_rate)',
  },
  recoveryPriority: ['carry_forward', 'loan', 'advance', 'other'],
};

/** Whole rupees → paise. */
export const rs = (rupees: number): bigint => BigInt(rupees) * 100n;

/** Paise → "1234.50" (exact, no floats). */
export function show(paise: bigint): string {
  const neg = paise < 0n;
  const a = neg ? -paise : paise;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
}

/** Lines of a result as code → rupees text. */
export function amounts(result: EmployeeResult): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of result.lines) out[l.code] = show(l.amount);
  return out;
}

export function totals(result: EmployeeResult): Record<string, string> {
  const t = result.totals;
  return {
    gross: show(t.gross),
    deductions: show(t.deductions),
    net: show(t.net),
    employer: show(t.employerContributions),
  };
}

/** Fixed-amount structure (whole rupees): basic, hra, special allowance. */
export function fixedSalary(
  a: { basic: number; hra?: number; special?: number },
  effectiveFrom = '2024-04-01',
): SalaryVersion {
  const components: SalaryVersion['components'] = [
    {
      name: 'basic',
      formula: 'basic_amount',
      pay: { category: 'basic', prorate: true, taxable: true },
    },
  ];
  const variables: SalaryVersion['variables'] = {
    basic_amount: { type: 'money', value: rs(a.basic) },
  };
  if (a.hra !== undefined) {
    components.push({
      name: 'hra',
      formula: 'hra_amount',
      pay: { category: 'hra', prorate: true, taxable: true },
    });
    variables.hra_amount = { type: 'money', value: rs(a.hra) };
  }
  if (a.special !== undefined) {
    components.push({
      name: 'special',
      formula: 'special_amount',
      pay: { category: 'other_allowances', prorate: true, taxable: true },
    });
    variables.special_amount = { type: 'money', value: rs(a.special) };
  }
  return { effectiveFrom, components, variables };
}

const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (y: number, m: number) =>
  m === 2 ? (y % 4 === 0 ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31;

/** Calendar-month pay period 'YYYY-MM', paid on its last day. */
export function month(ym: string): EmployeeInput['period'] {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const to = `${y}-${pad(m)}-${pad(lastDay(y, m))}`;
  return { from: `${y}-${pad(m)}-01`, to, payDate: to };
}

/** Invented employee INV-001 in invented state XA earning ₹22,000 (12,000 + 6,000 + 4,000). */
export function employee(ym: string, over: Partial<EmployeeInput> = {}): EmployeeInput {
  return {
    employeeId: 'INV-001',
    period: month(ym),
    scope: { country: 'IN', state: 'XA', entity: 'INVCO' },
    employment: { joiningDate: '2024-01-01' },
    salary: [fixedSalary({ basic: 12000, hra: 6000, special: 4000 })],
    statutory: {
      pf: { restrictToCeiling: true, epsMember: true, ageYears: 30 },
      esi: { coveredEarlierInPeriod: false, isDisabled: false, withinDisabilityWaiver: false },
      professionalTax: { isWoman: false, exempt: false },
      lwf: { applicable: true },
      minimumWage: { zone: 'z1', skill: 'skilled' },
    },
    time: { lopDays: '0' },
    oneOffEarnings: [],
    deductions: [],
    carryForwards: [],
    tax: {
      regime: 'new',
      ageBand: 'below_60',
      resident: true,
      taxYearEnd: '2027-03-31',
      ytdTaxableSalary: 0n,
      ytdTds: 0n,
    },
    ytd: { professionalTax: 0n, ptBasisGrossBefore: 0n },
    policy: POLICY,
    history: [],
    ...over,
  };
}

/** Stored inputs of a period (history entries carry no history of their own). */
export function asPeriod(input: EmployeeInput): PeriodInput {
  const out: Partial<EmployeeInput> = { ...input };
  delete out.history;
  return out as PeriodInput;
}
