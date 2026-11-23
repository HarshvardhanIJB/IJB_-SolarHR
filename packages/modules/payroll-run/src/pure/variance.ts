import { toJson } from '@solarhr/payroll';
import { arrearsCauseOf, arrearsPeriodOf, ARREARS_SECTION } from './arrears';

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
  | 'late_loss_of_pay'
  | 'loss_of_pay_taken_back'
  | 'tax'
  | 'rule_version'
  | 'held'
  | 'released'
  | 'previous_joined'
  | 'previous_loss_of_pay'
  | 'previous_held'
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
  /** Pay periods the run's late loss of pay and reversals of loss of pay belong to (for naming arrears lines). */
  lateLopPeriods?: readonly string[];
  reversalPeriods?: readonly string[];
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
  /** Rule versions that were not in last month's pins (or, if none, those that no longer are): the rules that changed. */
  changedPins: string[];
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

function arrearsSectionOf(s: PersonSnapshot, line: PersonSnapshot['lines'][number]): string {
  return ARREARS_SECTION[
    arrearsCauseOf(
      arrearsPeriodOf(line.code),
      { lateLop: s.lateLopPeriods ?? [], reversals: s.reversalPeriods ?? [] },
      line.amount,
    )
  ];
}

/** The kinds of arrears a person's lines hold (those whose sum passes the test). */
function arrearsKinds(
  s: PersonSnapshot,
  nonZero: (amount: bigint) => boolean,
): ('arrears' | 'late_loss_of_pay' | 'loss_of_pay_taken_back')[] {
  return (
    Object.values(ARREARS_SECTION) as ('arrears' | 'late_loss_of_pay' | 'loss_of_pay_taken_back')[]
  ).filter((section) =>
    nonZero(sumOf(s.lines, (l) => l.section === 'arrears' && arrearsSectionOf(s, l) === section)),
  );
}

/** Days as text ("1.5") in thousandths, for comparing with zero and with each other. */
function milli(days: string): number {
  const n = Number(days);
  return Number.isFinite(n) ? Math.round(n * 1000) : 0;
}

/** The rule versions that differ between two runs: new ones, or when only some were dropped, those. */
export function changedPins(current: readonly string[], previous: readonly string[]): string[] {
  const before = new Set(previous);
  const now = new Set(current);
  const added = current.filter((x) => !before.has(x));
  if (added.length > 0) return [...new Set(added)].sort();
  return [...new Set(previous.filter((x) => !now.has(x)))].sort();
}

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
    for (const kind of arrearsKinds(current, (x) => x !== 0n)) out.push(kind);
    return out;
  }
  // Last month's figure may be the unusual one: a part month, loss of pay, or pay held back.
  const previousJoined =
    previous.joiningDate >= previous.period.from && previous.joiningDate <= previous.period.to;
  if (previousJoined && !joinedHere) out.push('previous_joined');
  if (current.lopDays !== previous.lopDays) {
    if (milli(current.lopDays) > 0) out.push('loss_of_pay');
    if (milli(previous.lopDays) > 0) out.push('previous_loss_of_pay');
  }
  if (previous.state === 'held') out.push('previous_held');
  const ot = (s: PersonSnapshot) => sumOf(s.lines, (l) => isOneOff(l.code, 'ot.'));
  if (ot(current) !== ot(previous)) out.push('overtime');
  if (current.salaryKey !== previous.salaryKey) out.push('pay_revision');
  const adj = (s: PersonSnapshot) =>
    sumOf(s.lines, (l) => isOneOff(l.code, 'adj.') || isOneOff(l.code, 'src.'));
  if (adj(current) !== adj(previous)) out.push('adjustment');
  // Arrears say what they are: late loss of pay and loss of pay taken back are not pay-revision arrears.
  for (const section of Object.values(ARREARS_SECTION)) {
    const part = (s: PersonSnapshot) =>
      sumOf(s.lines, (l) => l.section === 'arrears' && arrearsSectionOf(s, l) === section);
    if (part(current) !== part(previous))
      out.push(section as 'arrears' | 'late_loss_of_pay' | 'loss_of_pay_taken_back');
  }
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
    changedPins:
      current && previous && reasons.includes('rule_version')
        ? changedPins(current.pinIds, previous.pinIds)
        : [],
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
