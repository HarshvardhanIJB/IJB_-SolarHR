import type { Dimensions, RegisterPerson, StoredLine } from './register';

/** Invented people and lines for unit tests (not seed data). */
export const line = (
  code: string,
  effect: StoredLine['effect'],
  amount: bigint,
  extra: Partial<StoredLine> = {},
): StoredLine => ({
  code,
  effect,
  amount,
  section:
    extra.section ??
    (effect === 'earning' ? 'earnings' : effect === 'employer' ? 'employer' : 'statutory'),
  label: extra.label ?? code,
  forPeriod: extra.forPeriod ?? null,
});

const dims = (d: string, c: string): Dimensions => ({
  departmentId: d,
  costCentreId: c,
  gradeId: 'g1',
  legalEntityId: 'e1',
  locationId: 'l1',
});

export function person(
  id: string,
  d: string,
  c: string,
  lines: StoredLine[],
  extra: Partial<RegisterPerson> = {},
): RegisterPerson {
  const gross = lines.filter((l) => l.effect === 'earning').reduce((a, l) => a + l.amount, 0n);
  const deductions = lines
    .filter((l) => l.effect === 'deduction')
    .reduce((a, l) => a + l.amount, 0n);
  const employer = lines.filter((l) => l.effect === 'employer').reduce((a, l) => a + l.amount, 0n);
  const net = gross - deductions;
  return {
    personId: id,
    employmentId: `emp-${id}`,
    employeeCode: `C${id}`,
    name: `Person ${id}`,
    state: 'included',
    mode: 'full',
    dims: dims(d, c),
    time: { employedDays: '31', basisDays: '31', payableDays: '31', lopDays: '0' },
    lines,
    totals: {
      gross,
      deductions,
      net,
      employerContributions: employer,
      employerCost: gross + employer,
    },
    payNet: net,
    ownNet: net,
    heldNet: 0n,
    releasedNet: 0n,
    releasedFromPeriod: null,
    ...extra,
  };
}

export const TEAM: RegisterPerson[] = [
  person('1', 'dA', 'cA', [
    line('earning.basic', 'earning', 5_000_000n, { label: 'Basic' }),
    line('earning.hra', 'earning', 2_000_000n, { label: 'House rent allowance' }),
    line('pf.employee', 'deduction', 600_000n, { label: 'PF (employee)' }),
    line('tds', 'deduction', 300_000n, { label: 'Income tax (TDS)' }),
    line('pf.employer', 'employer', 600_000n, { label: 'PF (employer)' }),
  ]),
  person('2', 'dA', 'cB', [
    line('earning.basic', 'earning', 4_000_050n, { label: 'Basic' }),
    line('arrears.x', 'earning', -133_333n, {
      section: 'late_loss_of_pay',
      label: 'Late loss of pay for July 2026: Basic',
      forPeriod: '2026-07-01',
    }),
    line('pf.employee', 'deduction', 480_000n, { label: 'PF (employee)' }),
    line('pf.employer', 'employer', 480_000n, { label: 'PF (employer)' }),
  ]),
  person(
    '3',
    'dB',
    'cC',
    [
      line('earning.basic', 'earning', 3_000_000n, { label: 'Basic' }),
      line('adj.1', 'earning', 500_000n, { section: 'adjustments', label: 'Referral bonus' }),
      line('pf.employee', 'deduction', 360_000n, { label: 'PF (employee)' }),
      line('pf.employer', 'employer', 360_000n, { label: 'PF (employer)' }),
    ],
    {
      state: 'held',
      payNet: 0n,
      heldNet: 3_140_000n,
    },
  ),
];
