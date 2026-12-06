import type { SourceLine, SourcePerson } from './members';

/** Invented people for the pure tests. */
export const line = (
  code: string,
  amount: bigint,
  effect: SourceLine['effect'] = code.endsWith('.employee') ? 'deduction' : 'employer',
  section = effect === 'deduction' ? 'statutory' : 'employer',
  forPeriod: string | null = null,
): SourceLine => ({ code, section, effect, amount, forPeriod });

export function person(
  n: number,
  name: string,
  over: Partial<SourcePerson> = {},
  lines?: SourceLine[],
): SourcePerson {
  return {
    personId: `00000000-0000-4000-8000-00000000000${n}`,
    employeeCode: `E00${n}`,
    name,
    runId: '00000000-0000-4000-8000-0000000000aa',
    runKind: 'regular',
    state: 'included',
    workState: 'MH',
    lines: lines ?? [
      line('pf.employee', 180000n),
      line('pf.employer_epf', 55000n),
      line('pf.eps', 125000n),
      line('pf.edli', 7500n),
      line('pf.admin', 7500n),
      line('pt.employee', 20000n),
    ],
    gross: 4500000n,
    time: { payableDays: '30', lopDays: '1', employedFrom: '2026-08-01', employedTo: '2026-08-31' },
    wages: { pfWage: 4376600n, contributionWage: 1500000n, epsWage: 1500000n, esiWage: null },
    ...over,
  };
}

export const TEAM: SourcePerson[] = [
  person(1, 'Anil Demo-Stat'),
  person(2, 'Bhavna Demo-Stat'),
  person(3, 'Chitra Demo-Stat'),
];
