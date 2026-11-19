/**
 * A payroll run: every employee independently (one bad employee never stops the run), the
 * establishment-level PF admin charges, run totals and the combined pin.
 */
import type { Pin, RuleBook, Scope } from '@solarhr/rules';
import { RuleContext, moneyOf, uniq } from './context';
import { computeEmployee, type ComputeOptions } from './employee';
import type { EmployeeInput, RunInput } from './input';
import { issue, ruleIssue, sortIssues } from './issues';
import {
  RESULT_FORMAT,
  type EmployeeResult,
  type EstablishmentCharge,
  type Issue,
  type RunResult,
} from './output';
import { PF, PF_ADMIN_CHARGES } from './wiring';

const ADMIN_CODE = PF.outputs.find((o) => o.output === 'admin_share')?.code;

export interface RunOptions {
  readonly taxCalculator?: ComputeOptions['taxCalculator'];
  /** Replay: pins per employee id, and per establishment key `<entity>|<period from>`. */
  readonly pins?: {
    readonly employees?: Readonly<Record<string, NonNullable<ComputeOptions['pins']>>>;
    readonly establishments?: Readonly<Record<string, Pin>>;
  };
}

export const establishmentKey = (entity: string, periodFrom: string) => `${entity}|${periodFrom}`;

function safeEmployee(
  book: RuleBook,
  input: EmployeeInput,
  options: ComputeOptions,
): EmployeeResult {
  try {
    return computeEmployee(book, input, options);
  } catch (error) {
    // computeEmployee does not throw; this is a last line of defence for the run.
    return {
      format: RESULT_FORMAT,
      employeeId: typeof input?.employeeId === 'string' ? input.employeeId : '',
      period: input?.period ?? { from: '', to: '', payDate: '' },
      status: 'blocked',
      lines: [],
      totals: { gross: 0n, deductions: 0n, net: 0n, employerContributions: 0n, employerCost: 0n },
      carryForwards: [],
      facts: {},
      issues: [
        issue('INTERNAL_ERROR', 'blocking', {
          message: error instanceof Error ? error.message : 'unknown',
        }),
      ],
      pins: { current: { versionIds: [] }, arrears: {} },
      pin: { versionIds: [] },
      taxCalculator: options.taxCalculator?.id ?? '',
    };
  }
}

export function computeRun(book: RuleBook, run: RunInput, options: RunOptions = {}): RunResult {
  const employees = run.employees.map((input) => {
    const pins = options.pins?.employees?.[input.employeeId];
    return safeEmployee(book, input, {
      ...(options.taxCalculator ? { taxCalculator: options.taxCalculator } : {}),
      ...(pins ? { pins } : {}),
    });
  });

  // PF admin charges per establishment (legal entity) and period, on total EPF wages.
  const groups = new Map<string, { scope: Scope; result: EmployeeResult[] }>();
  run.employees.forEach((input, i) => {
    const result = employees[i] as EmployeeResult;
    if (result.status !== 'ok' || !result.facts.pf) return;
    const entity = input.scope.entity ?? '';
    const key = establishmentKey(entity, input.period.from);
    const scope: Scope = { country: input.scope.country, ...(entity ? { entity } : {}) };
    const g = groups.get(key) ?? { scope, result: [] };
    g.result.push(result);
    groups.set(key, g);
  });
  const issues: Issue[] = [];
  const establishments: EstablishmentCharge[] = [];
  for (const key of [...groups.keys()].sort()) {
    const g = groups.get(key) as { scope: Scope; result: EmployeeResult[] };
    const first = g.result[0] as EmployeeResult;
    const totalEpfWages = g.result.reduce((s, r) => s + (r.facts.pf?.contributionWage ?? 0n), 0n);
    const employeeShares = g.result.reduce(
      (s, r) => s + r.lines.filter((l) => l.code === ADMIN_CODE).reduce((a, l) => a + l.amount, 0n),
      0n,
    );
    const pin = options.pins?.establishments?.[key];
    try {
      const ctx = new RuleContext(book, pin ? book.pinned(pin) : book, g.scope);
      const out = ctx.formula(PF_ADMIN_CHARGES.pack, PF_ADMIN_CHARGES.field, first.period.to, {
        total_epf_wages: totalEpfWages,
      });
      const adminCharges = moneyOf(out.value);
      establishments.push({
        entity: g.scope.entity ?? '',
        period: first.period,
        totalEpfWages,
        adminCharges,
        employeeShares,
        topUp: adminCharges - employeeShares,
        explain: [
          { title: `formula:${PF_ADMIN_CHARGES.pack}.${PF_ADMIN_CHARGES.field}`, steps: out.steps },
        ],
        pin: ctx.session.pin(),
      });
    } catch (error) {
      try {
        issues.push(ruleIssue(error, { pack: PF_ADMIN_CHARGES.pack, establishment: key }));
      } catch {
        issues.push(issue('INTERNAL_ERROR', 'blocking', { establishment: key }));
      }
    }
  }

  let gross = 0n;
  let deductions = 0n;
  let employer = 0n;
  let blocked = 0;
  for (const r of employees) {
    gross += r.totals.gross;
    deductions += r.totals.deductions;
    employer += r.totals.employerContributions;
    if (r.status !== 'ok') blocked += 1;
  }
  const topUps = establishments.reduce((s, e) => s + e.topUp, 0n);
  return {
    format: RESULT_FORMAT,
    runId: run.runId,
    employees,
    establishments,
    totals: {
      gross,
      deductions,
      net: gross - deductions,
      employerContributions: employer,
      employerCost: gross + employer,
      employees: employees.length,
      blocked,
      employerCostWithEstablishment: gross + employer + topUps,
    },
    issues: sortIssues(issues),
    pin: {
      versionIds: uniq([
        ...employees.flatMap((r) => r.pin.versionIds),
        ...establishments.flatMap((e) => e.pin.versionIds),
      ]),
    },
  };
}
