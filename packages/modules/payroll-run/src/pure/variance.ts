import { toJson } from '@solarhr/payroll';

/*
 * Variance against the previous run: per person the change in gross, deductions and net, with the
 * reasons the system can name, and whether it is large enough (by the thresholds held as data) to
 * need a second look. Pure: it works on plain figures taken from the stored results.
 */

export type VarianceReason =
  | 'joined'
  | 'left'
  | 'loss_of_pay'
  | 'overtime'
  | 'pay_revision'
  | 'adjustment'
  | 'arrears'
  | 'tax'
  | 'rule_version'
  | 'held'
  | 'released'
  | 'new_in_run'
  | 'not_in_run';

export interface Totals4 {
  gross: bigint;
  deductions: bigint;
  net: bigint;
  employerCost: bigint;
}

/** What variance needs to know about one person in one run. */
export interface PersonSnapshot {
  state: 'included' | 'excluded' | 'held';
  mode: 'full' | 'one_off' | 'release';
  blocked: boolean;
  totals: Totals4;
  /** Net days of loss of pay in the period ("0", "1.5"). */
  lopDays: string;
  lines: readonly { code: string; section: string; amount: bigint }[];
  /** The salary versions of the input (canonical JSON text compared for equality, never shown). */
  salaryKey: string;
  period: { from: string; to: string };
  joiningDate: string;
  exitDate: string | null;
  pinIds: readonly string[];
}

export interface Thresholds {
  /** Flag a change of net by at least this many basis points of last run's net (0 = off). */
  percentBp: bigint;
  /** Flag a change of net by at least this many paise (0 = off). */
  amount: bigint;
}

export interface Variance {
  personId: string;
  reasons: VarianceReason[];
  gross: { previous: bigint; current: bigint; change: bigint };
  deductions: { previous: bigint; current: bigint; change: bigint };
  net: { previous: bigint; current: bigint; change: bigint };
  flagged: boolean;
  /** Why it is flagged: over the threshold, or a person who joined, left or is held. */
  flagReasons: (
    'threshold_amount' | 'threshold_percent' | 'joined' | 'left' | 'held' | 'blocked'
  )[];
}

const ZERO: Totals4 = { gross: 0n, deductions: 0n, net: 0n, employerCost: 0n };
const abs = (x: bigint) => (x < 0n ? -x : x);
const sumOf = (
  lines: PersonSnapshot['lines'],
  pick: (l: PersonSnapshot['lines'][number]) => boolean,
) => lines.filter(pick).reduce((s, l) => s + l.amount, 0n);

/**
 * The engine names a one-off earning `oneoff.<code>`, a one-off deduction `deduction.<code>` and a
 * recovery `recovery.<code>`; our codes start with `ot.` (overtime and holiday work), `adj.`
 * (approved adjustments) or `src.` (input sources).
 */
export function oneOffKind(code: string): 'ot' | 'adj' | 'src' | null {
  const m = /^(?:oneoff|deduction|recovery)\.(ot|adj|src)\./.exec(code);
  return m ? (m[1] as 'ot' | 'adj' | 'src') : null;
}
const isOneOff = (code: string, prefix: string) => oneOffKind(code) === prefix.replace('.', '');

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((x) => set.has(x));
}

/** The reasons a person's pay differs between two runs, most telling first. */
export function reasonsFor(
  current: PersonSnapshot | null,
  previous: PersonSnapshot | null,
): VarianceReason[] {
  const out: VarianceReason[] = [];
  if (!current) return previous ? ['not_in_run'] : [];
  if (current.state === 'held') out.push('held');
  if (current.mode === 'release') out.push('released');
  const joinedHere =
    current.joiningDate >= current.period.from && current.joiningDate <= current.period.to;
  const leftHere =
    current.exitDate !== null &&
    current.exitDate >= current.period.from &&
    current.exitDate <= current.period.to;
  if (joinedHere) out.push('joined');
  if (leftHere) out.push('left');
  if (!previous) {
    if (!joinedHere) out.push('new_in_run');
    // Nothing to compare with: what the person is paid this time is the whole change.
    const adj = current.lines.some((l) => isOneOff(l.code, 'adj.') || isOneOff(l.code, 'src.'));
    if (adj) out.push('adjustment');
    if (current.lines.some((l) => l.section === 'arrears' && l.amount !== 0n)) out.push('arrears');
    return out;
  }
  if (current.lopDays !== previous.lopDays) out.push('loss_of_pay');
  const ot = (s: PersonSnapshot) => sumOf(s.lines, (l) => isOneOff(l.code, 'ot.'));
  if (ot(current) !== ot(previous)) out.push('overtime');
  if (current.salaryKey !== previous.salaryKey) out.push('pay_revision');
  const adj = (s: PersonSnapshot) =>
    sumOf(s.lines, (l) => isOneOff(l.code, 'adj.') || isOneOff(l.code, 'src.'));
  if (adj(current) !== adj(previous)) out.push('adjustment');
  const arrears = (s: PersonSnapshot) => sumOf(s.lines, (l) => l.section === 'arrears');
  if (arrears(current) !== arrears(previous)) out.push('arrears');
  const tds = (s: PersonSnapshot) => sumOf(s.lines, (l) => l.code === 'tds');
  if (tds(current) !== tds(previous)) out.push('tax');
  if (!sameSet(current.pinIds, previous.pinIds)) out.push('rule_version');
  return out;
}

export function varianceFor(
  personId: string,
  current: PersonSnapshot | null,
  previous: PersonSnapshot | null,
  thresholds: Thresholds,
): Variance {
  const c = current?.totals ?? ZERO;
  const p = previous?.totals ?? ZERO;
  const reasons = reasonsFor(current, previous);
  const change = c.net - p.net;
  const flagReasons: Variance['flagReasons'] = [];
  if (thresholds.amount > 0n && abs(change) >= thresholds.amount)
    flagReasons.push('threshold_amount');
  if (thresholds.percentBp > 0n) {
    if (p.net > 0n) {
      if (abs(change) * 10_000n >= thresholds.percentBp * p.net)
        flagReasons.push('threshold_percent');
    } else if (c.net > 0n) {
      flagReasons.push('threshold_percent');
    }
  }
  if (reasons.includes('joined')) flagReasons.push('joined');
  if (reasons.includes('left')) flagReasons.push('left');
  if (reasons.includes('held')) flagReasons.push('held');
  if (current?.blocked) flagReasons.push('blocked');
  return {
    personId,
    reasons,
    gross: { previous: p.gross, current: c.gross, change: c.gross - p.gross },
    deductions: {
      previous: p.deductions,
      current: c.deductions,
      change: c.deductions - p.deductions,
    },
    net: { previous: p.net, current: c.net, change },
    flagged: flagReasons.length > 0,
    flagReasons,
  };
}

/** Variance of every person in either run, largest change of net first. */
export function runVariance(
  current: ReadonlyMap<string, PersonSnapshot>,
  previous: ReadonlyMap<string, PersonSnapshot>,
  thresholds: Thresholds,
): Variance[] {
  const ids = new Set([...current.keys(), ...previous.keys()]);
  return [...ids]
    .map((id) => varianceFor(id, current.get(id) ?? null, previous.get(id) ?? null, thresholds))
    .sort((a, b) => {
      const x = abs(b.net.change) - abs(a.net.change);
      return x > 0n ? 1 : x < 0n ? -1 : a.personId < b.personId ? -1 : 1;
    });
}

/** Totals of a variance list: the whole run against the previous one. */
export function varianceTotals(list: readonly Variance[]) {
  const sum = (pick: (v: Variance) => { previous: bigint; current: bigint }) =>
    list.reduce(
      (acc, v) => ({
        previous: acc.previous + pick(v).previous,
        current: acc.current + pick(v).current,
      }),
      { previous: 0n, current: 0n },
    );
  const g = sum((v) => v.gross);
  const d = sum((v) => v.deductions);
  const n = sum((v) => v.net);
  return {
    gross: { ...g, change: g.current - g.previous },
    deductions: { ...d, change: d.current - d.previous },
    net: { ...n, change: n.current - n.previous },
    flagged: list.filter((v) => v.flagged).length,
  };
}

/** A canonical text of the salary of an input, compared for equality only. */
export function salaryKeyOf(salary: unknown): string {
  return toJson(salary);
}
