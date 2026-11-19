/**
 * Arrears: each earlier period in the history is recomputed with the current effective-dated
 * salary and any loss of pay reported late for it, under the rule versions of that period (its
 * pin when one is supplied). The difference from what was paid for it (its own lines plus arrears
 * already paid for it later) becomes separately labelled arrears lines. Statutory contributions
 * follow the period they belong to; TDS does not (arrears are taxed when paid, in the current
 * period).
 */
import { ZERO, add, type Pin, type Rational, type RuleBook } from '@solarhr/rules';
import type { EmployeeInput, PeriodInput } from './input';
import { PayrollAbort, issue } from './issues';
import type { DraftLine } from './lines';
import type { EmployeeResult, Issue, LineSection, PayLine } from './output';
import { computePeriod } from './period';
import { dec } from './time';

const DIFFED: ReadonlySet<LineSection> = new Set(['earnings', 'employer', 'statutory']);
/** Code of the TDS line (taxed in the period paid, never recomputed for arrears). */
export const TDS_CODE = 'tds';

export const arrearsCode = (periodFrom: string, code: string) => `arrears.${periodFrom}.${code}`;

export interface ArrearsOutcome {
  readonly lines: DraftLine[];
  readonly pins: Record<string, Pin>;
}

function diffable(line: PayLine | DraftLine): boolean {
  return DIFFED.has(line.section) && line.code !== TDS_CODE;
}

export function computeArrears(
  book: RuleBook,
  input: EmployeeInput,
  pinsOverride: Readonly<Record<string, Pin>> | undefined,
  issues: Issue[],
): ArrearsOutcome {
  const history = [...input.history].sort((a, b) =>
    a.input.period.from < b.input.period.from
      ? -1
      : a.input.period.from > b.input.period.from
        ? 1
        : 0,
  );
  const lines: DraftLine[] = [];
  const pins: Record<string, Pin> = {};

  // Loss of pay reported late, summed over every input that reported some (current and stored).
  const late = new Map<string, Rational>();
  for (const source of [input, ...history.map((h) => h.input)]) {
    for (const l of source.time.lateLop ?? []) {
      late.set(l.periodFrom, add(late.get(l.periodFrom) ?? ZERO, dec(l.days)));
    }
  }
  const known = new Set(history.map((h) => h.input.period.from));
  for (const l of input.time.lateLop ?? []) {
    if (!known.has(l.periodFrom))
      issues.push(
        issue('MISSING_HISTORY', 'blocking', { periodFrom: l.periodFrom, reason: 'late_lop' }),
      );
  }

  // Everything already paid for a period: its own lines plus arrears paid for it later.
  const paidFor = (periodFrom: string, own: readonly PayLine[]): Map<string, bigint> => {
    const paid = new Map<string, bigint>();
    for (const l of own) if (diffable(l)) paid.set(l.code, (paid.get(l.code) ?? 0n) + l.amount);
    const prefix = arrearsCode(periodFrom, '');
    for (const h of history) {
      for (const l of (h.result as EmployeeResult).lines ?? []) {
        if (l.forPeriod === periodFrom && l.code.startsWith(prefix)) {
          const code = l.code.slice(prefix.length);
          paid.set(code, (paid.get(code) ?? 0n) + l.amount);
        }
      }
    }
    return paid;
  };

  for (const entry of history) {
    const from = entry.input.period.from;
    if (from >= input.period.from) {
      issues.push(issue('HISTORY_IGNORED', 'warning', { periodFrom: from }));
      continue;
    }
    const stored = entry.result as EmployeeResult;
    if (stored.status !== 'ok' || !Array.isArray(stored.lines)) {
      issues.push(issue('HISTORY_BLOCKED', 'blocking', { periodFrom: from }));
      continue;
    }
    const recompute: PeriodInput = {
      ...entry.input,
      salary: input.salary,
      employment: input.employment,
      deductions: [],
      carryForwards: [],
    };
    const local: Issue[] = [];
    const pin = pinsOverride?.[from] ?? entry.pin;
    let calc;
    try {
      calc = computePeriod(book, recompute, local, {
        pin,
        extraLop: late.get(from) ?? ZERO,
      });
    } catch (error) {
      if (error instanceof PayrollAbort) {
        issues.push({ ...error.issue, params: { ...error.issue.params, arrearsFor: from } });
        continue;
      }
      throw error;
    }
    const blocking = local.filter((i) => i.severity === 'blocking');
    issues.push(
      ...local
        .filter((i) => i.code !== 'LOP_EXCEEDS_PAYABLE_DAYS' || blocking.length === 0)
        .map((i) => ({ ...i, params: { ...i.params, arrearsFor: from } })),
    );
    pins[from] = calc.ctx.session.pin();
    if (blocking.length > 0) continue;

    const paid = paidFor(from, stored.lines);
    const recomputed = new Map<string, DraftLine>();
    for (const l of calc.lines) if (diffable(l)) recomputed.set(l.code, l);
    const storedByCode = new Map(stored.lines.map((l) => [l.code, l]));
    const codes = [...recomputed.keys(), ...[...paid.keys()].filter((c) => !recomputed.has(c))];
    for (const code of codes) {
      const now = recomputed.get(code);
      const before = paid.get(code) ?? 0n;
      const diff = (now?.amount ?? 0n) - before;
      if (diff === 0n) continue;
      const template = now ?? storedByCode.get(code);
      if (!template) continue;
      lines.push({
        code: arrearsCode(from, code),
        section: 'arrears',
        effect: template.effect,
        labelKey: 'payroll.line.arrears',
        labelParams: { line: template.labelKey, period: from },
        amount: diff,
        wageBases: [...template.wageBases],
        ...(template.taxable !== undefined ? { taxable: template.taxable } : {}),
        forPeriod: from,
        explain: [
          ...(now?.explain ?? []),
          {
            title: 'arrears',
            params: { period: from, recomputed: String(now?.amount ?? 0n), paid: String(before) },
            steps: [],
          },
        ],
        versionIds: [...(now?.versionIds ?? [])],
      });
    }
  }
  return { lines, pins };
}
