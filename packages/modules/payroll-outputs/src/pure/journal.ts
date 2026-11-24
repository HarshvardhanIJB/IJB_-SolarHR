import { sum } from './money';
import { amountsOf, columnKey, type RegisterPerson } from './register';

/*
 * The accounting journal of a locked run. Each pay line code maps (effective-dated data, held
 * elsewhere) to a ledger name and whether it is split by department and cost centre. Earnings and the
 * employer's costs are debits; deductions, the employer's statutory payables and the net payable are
 * credits. A line that sums below zero flips to the other side, never a negative amount. Debits equal
 * credits to the paisa or no journal is made.
 */

export interface LedgerMapping {
  key: string;
  ledger: string;
  splitDepartment: boolean;
  splitCostCentre: boolean;
}

export const NET_PAYABLE_KEY = 'net_payable';
export const HELD_RELEASE_KEY = 'held_release';
export const payableKey = (code: string) => `payable:${code}`;

export type Side = 'debit' | 'credit';

export interface JournalLine {
  ledger: string;
  side: Side;
  departmentId: string | null;
  costCentreId: string | null;
  amount: bigint;
}

export interface Journal {
  lines: JournalLine[];
  debit: bigint;
  credit: bigint;
  balanced: boolean;
  /** Net payable credited: what the bank files pay plus what is held. */
  netPayable: bigint;
}

export interface KeyNeed {
  key: string;
  /** The words for the mapping screen. */
  label: string;
  /** Where the amount lands naturally. */
  side: Side;
  kind: 'earning' | 'deduction' | 'employer' | 'employer_payable' | 'net' | 'held_release';
}

/** Every mapping key the people of a run need, with its words. */
export function keysNeeded(people: readonly RegisterPerson[]): KeyNeed[] {
  const out = new Map<string, KeyNeed>();
  const add = (n: KeyNeed) => out.has(n.key) || out.set(n.key, n);
  const groupLabel: Record<string, string> = {
    arrears: 'Arrears',
    late_loss_of_pay: 'Late loss of pay',
    loss_of_pay_taken_back: 'Loss of pay taken back',
    adjustments: 'Adjustments',
  };
  for (const p of people) {
    for (const line of p.lines) {
      const key = columnKey(line);
      const label = groupLabel[line.section]
        ? `${groupLabel[line.section]}${line.effect === 'deduction' ? ' (deduction)' : ''}`
        : line.label;
      if (line.effect === 'earning') add({ key, label, side: 'debit', kind: 'earning' });
      else if (line.effect === 'deduction') add({ key, label, side: 'credit', kind: 'deduction' });
      else {
        add({ key, label, side: 'debit', kind: 'employer' });
        add({
          key: payableKey(key),
          label: `${label}: payable`,
          side: 'credit',
          kind: 'employer_payable',
        });
      }
    }
    if (p.totals.net !== 0n || p.releasedNet !== 0n)
      add({ key: NET_PAYABLE_KEY, label: 'Net salary payable', side: 'credit', kind: 'net' });
    if (p.releasedNet !== 0n)
      add({
        key: HELD_RELEASE_KEY,
        label: 'Held salary released',
        side: 'debit',
        kind: 'held_release',
      });
  }
  return [...out.values()];
}

/** Builds the journal. `unmapped` lists the keys that have no ledger; the journal is not usable until that is empty. */
export function buildJournal(
  people: readonly RegisterPerson[],
  mapping: ReadonlyMap<string, LedgerMapping>,
): { journal: Journal | null; unmapped: KeyNeed[] } {
  const unmapped = keysNeeded(people).filter((n) => !mapping.has(n.key));
  if (unmapped.length > 0) return { journal: null, unmapped };

  // signed amount on the natural side, by ledger and dimensions
  const acc = new Map<string, JournalLine & { natural: Side }>();
  const put = (key: string, natural: Side, p: RegisterPerson, amount: bigint) => {
    if (amount === 0n) return;
    const m = mapping.get(key)!;
    const departmentId = m.splitDepartment ? p.dims.departmentId : null;
    const costCentreId = m.splitCostCentre ? p.dims.costCentreId : null;
    const id = `${natural}|${m.ledger}|${departmentId ?? ''}|${costCentreId ?? ''}`;
    const row = acc.get(id);
    if (row) row.amount += amount;
    else
      acc.set(id, { ledger: m.ledger, side: natural, natural, departmentId, costCentreId, amount });
  };
  for (const p of people) {
    const amounts = amountsOf(p);
    const byKey = new Map<string, { effect: string }>();
    for (const line of p.lines) byKey.set(columnKey(line), { effect: line.effect });
    for (const [key, amount] of amounts) {
      const effect = byKey.get(key)!.effect;
      if (effect === 'earning') put(key, 'debit', p, amount);
      else if (effect === 'deduction') put(key, 'credit', p, amount);
      else {
        put(key, 'debit', p, amount);
        put(payableKey(key), 'credit', p, amount);
      }
    }
    put(NET_PAYABLE_KEY, 'credit', p, p.totals.net + p.releasedNet);
    put(HELD_RELEASE_KEY, 'debit', p, p.releasedNet);
  }
  const lines: JournalLine[] = [];
  for (const row of acc.values()) {
    if (row.amount === 0n) continue;
    const flipped = row.amount < 0n;
    lines.push({
      ledger: row.ledger,
      side: flipped ? (row.natural === 'debit' ? 'credit' : 'debit') : row.natural,
      departmentId: row.departmentId,
      costCentreId: row.costCentreId,
      amount: flipped ? -row.amount : row.amount,
    });
  }
  lines.sort(
    (a, b) =>
      (a.side === b.side ? 0 : a.side === 'debit' ? -1 : 1) ||
      a.ledger.localeCompare(b.ledger) ||
      (a.departmentId ?? '').localeCompare(b.departmentId ?? '') ||
      (a.costCentreId ?? '').localeCompare(b.costCentreId ?? ''),
  );
  const debit = sum(lines.filter((l) => l.side === 'debit').map((l) => l.amount));
  const credit = sum(lines.filter((l) => l.side === 'credit').map((l) => l.amount));
  const netPayable = sum(people.map((p) => p.totals.net + p.releasedNet));
  return {
    journal: { lines, debit, credit, balanced: debit === credit, netPayable },
    unmapped: [],
  };
}
