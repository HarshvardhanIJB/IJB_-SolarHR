import type { EmployeeResult } from '@solarhr/payroll';

/*
 * Run totals: the sum of the people's results, to the paisa. A person counts when their result is ok;
 * a held person is in the calculation but not in the payment; a released hold is paid in the run that
 * releases it. Nothing here is rounded or estimated.
 */

export interface TotalsRow {
  state: 'included' | 'excluded' | 'held';
  mode: 'full' | 'one_off' | 'release';
  /** The person's result in this run (null for an excluded person, or a person with no result). */
  result: Pick<EmployeeResult, 'status' | 'totals'> | null;
  /** The net of the held row this one releases (paid in this run), if any. */
  releasedNet?: bigint;
}

export interface RunTotals {
  people: number;
  blocked: number;
  excluded: number;
  held: number;
  released: number;
  gross: bigint;
  deductions: bigint;
  net: bigint;
  employerContributions: bigint;
  employerCost: bigint;
  /** Net of people held in this run: calculated, not paid. */
  heldNet: bigint;
  /** Net of holds released in this run: paid now, calculated in the earlier run. */
  releasedNet: bigint;
  /** What is paid out by this run: net of included people plus released holds. */
  payNet: bigint;
}

export const ZERO_TOTALS: RunTotals = {
  people: 0,
  blocked: 0,
  excluded: 0,
  held: 0,
  released: 0,
  gross: 0n,
  deductions: 0n,
  net: 0n,
  employerContributions: 0n,
  employerCost: 0n,
  heldNet: 0n,
  releasedNet: 0n,
  payNet: 0n,
};

export function sumRun(rows: readonly TotalsRow[]): RunTotals {
  const t = { ...ZERO_TOTALS };
  for (const row of rows) {
    if (row.state === 'excluded') {
      t.excluded += 1;
      continue;
    }
    if (row.releasedNet !== undefined && row.releasedNet > 0n) {
      t.released += 1;
      t.releasedNet += row.releasedNet;
      t.payNet += row.releasedNet;
    }
    if (row.mode === 'release') continue;
    t.people += 1;
    const r = row.result;
    if (!r || r.status !== 'ok') {
      t.blocked += 1;
      continue;
    }
    t.gross += r.totals.gross;
    t.deductions += r.totals.deductions;
    t.net += r.totals.net;
    t.employerContributions += r.totals.employerContributions;
    t.employerCost += r.totals.employerCost;
    if (row.state === 'held') {
      t.held += 1;
      t.heldNet += r.totals.net;
    } else {
      t.payNet += r.totals.net;
    }
  }
  return t;
}

/** The totals as the screens receive them: paise as text (the transport carries no bigint), counts as numbers. */
export interface RunTotalsView {
  people: number;
  blocked: number;
  excluded: number;
  held: number;
  released: number;
  gross: string;
  deductions: string;
  net: string;
  employerContributions: string;
  employerCost: string;
  heldNet: string;
  releasedNet: string;
  payNet: string;
}

export function totalsView(t: RunTotals): RunTotalsView {
  return {
    people: t.people,
    blocked: t.blocked,
    excluded: t.excluded,
    held: t.held,
    released: t.released,
    gross: t.gross.toString(),
    deductions: t.deductions.toString(),
    net: t.net.toString(),
    employerContributions: t.employerContributions.toString(),
    employerCost: t.employerCost.toString(),
    heldNet: t.heldNet.toString(),
    releasedNet: t.releasedNet.toString(),
    payNet: t.payNet.toString(),
  };
}
