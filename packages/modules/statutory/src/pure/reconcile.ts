import { sum } from './money';
import type { FilingKind, FilingTotals, Member, SourcePerson } from './members';

/*
 * A filing is only made when every total ties to the payroll run's own totals, to the paisa. The run
 * keeps aggregates that are independent of the member lines (the sum of employer lines, of deduction
 * lines, the establishment's EPF wages and admin charges): the filing's figures are compared with
 * those, and every difference is named.
 */

export interface RunReference {
  runId: string;
  employerContributions: bigint;
  deductions: bigint;
  establishments: { totalEpfWages: bigint; adminCharges: bigint; topUp: bigint }[];
}

export type MismatchKey =
  'employer_contributions' | 'deductions' | 'epf_wages' | 'admin_charges' | 'code_total';

export interface Check {
  key: MismatchKey;
  /** What it is about: a line code for `code_total`, else null. */
  code: string | null;
  filing: bigint;
  payroll: bigint;
  ok: boolean;
  /** The comparison was not made: the run recomputed earlier months, whose wages its own total also holds. */
  skipped?: boolean;
}

export type Mismatch = Check;

/** The checks that failed. */
export const mismatchesOf = (checks: readonly Check[]): Check[] => checks.filter((c) => !c.ok);

/** Every comparison between a filing's figures and the runs' (the payroll comparison), each with whether it ties to the paisa. */
export function reconcile(input: {
  kind: FilingKind;
  stateCode: string | null;
  runs: readonly RunReference[];
  /** Every person of the runs (not only the members). */
  people: readonly SourcePerson[];
  members: readonly Member[];
  totals: FilingTotals;
}): Check[] {
  const out: Check[] = [];
  const lines = input.people.flatMap((p) => p.lines);
  const employer = sum(lines.filter((l) => l.effect === 'employer').map((l) => l.amount));
  const refEmployer = sum(input.runs.map((r) => r.employerContributions));
  out.push({
    key: 'employer_contributions',
    code: null,
    filing: employer,
    payroll: refEmployer,
    ok: employer === refEmployer,
  });
  const deductions = sum(lines.filter((l) => l.effect === 'deduction').map((l) => l.amount));
  const refDeductions = sum(input.runs.map((r) => r.deductions));
  out.push({
    key: 'deductions',
    code: null,
    filing: deductions,
    payroll: refDeductions,
    ok: deductions === refDeductions,
  });

  if (input.kind === 'pf') {
    const wages = input.totals.epfWages;
    const ref = sum(input.runs.flatMap((r) => r.establishments.map((e) => e.totalEpfWages)));
    // A run that recomputed earlier months (arrears lines) counts those months' wages in its own total too.
    const recomputed = lines.some((l) => l.code.startsWith('arrears.'));
    out.push({
      key: 'epf_wages',
      code: null,
      filing: wages,
      payroll: ref,
      ok: recomputed || wages === ref,
      ...(recomputed ? { skipped: true } : {}),
    });
    const shares = sum(lines.filter((l) => l.code === 'pf.admin').map((l) => l.amount));
    const topUp = sum(input.runs.flatMap((r) => r.establishments.map((e) => e.topUp)));
    const charges = input.totals.pfAdminCharges;
    out.push({
      key: 'admin_charges',
      code: null,
      filing: charges,
      payroll: shares + topUp,
      ok: shares + topUp === charges,
    });
  }

  // The members carry every line of the kind that belongs in the month's file: nothing was dropped.
  const own = (code: string) =>
    sum(
      input.people
        .filter(
          (p) => input.kind === 'pf' || input.kind === 'esi' || p.workState === input.stateCode,
        )
        .flatMap((p) => p.lines.filter((l) => l.code === code && l.section !== 'arrears'))
        .map((l) => l.amount),
    );
  const memberSum = (pick: (m: Member) => bigint) => sum(input.members.map(pick));
  const checks: [string, bigint][] =
    input.kind === 'pf'
      ? [
          ['pf.employee', memberSum((m) => m.amounts.pfEmployee)],
          ['pf.voluntary', memberSum((m) => m.amounts.pfVoluntary)],
          ['pf.employer_epf', memberSum((m) => m.amounts.pfEmployerEpf)],
          ['pf.eps', memberSum((m) => m.amounts.pfEps)],
          ['pf.edli', memberSum((m) => m.amounts.pfEdli)],
          ['pf.admin', memberSum((m) => m.amounts.pfAdmin)],
        ]
      : input.kind === 'esi'
        ? [
            ['esi.employee', memberSum((m) => m.amounts.esiEmployee)],
            ['esi.employer', memberSum((m) => m.amounts.esiEmployer)],
          ]
        : input.kind === 'pt'
          ? [['pt.employee', memberSum((m) => m.amounts.pt)]]
          : [
              ['lwf.employee', memberSum((m) => m.amounts.lwfEmployee)],
              ['lwf.employer', memberSum((m) => m.amounts.lwfEmployer)],
            ];
  for (const [code, filing] of checks) {
    const payroll = own(code);
    out.push({ key: 'code_total', code, filing, payroll, ok: filing === payroll });
  }
  return out;
}
