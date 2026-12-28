import type { ScopedSession } from '@solarhr/core';

/*
 * The seam through which the settlements module says whose final settlement a run carries, so the
 * company can post a settlement as its own voucher (WP-63a). The answer is ids only; the caller has
 * already checked its own right to the run's journal.
 */

export interface SettlementRow {
  settlementId: string;
  personId: string;
  /** True once this run has paid it: its voucher can be taken. */
  paid: boolean;
}

export type SettlementRowsSource = (
  s: ScopedSession,
  run: { id: string; legalEntityId: string; periodFrom: string; periodTo: string },
) => Promise<readonly SettlementRow[]>;

let source: SettlementRowsSource | null = null;

export function registerSettlementRows(next: SettlementRowsSource | null): void {
  source = next;
}

export async function settlementRowsFor(
  s: ScopedSession,
  run: Parameters<SettlementRowsSource>[1],
): Promise<readonly SettlementRow[]> {
  return source ? source(s, run) : [];
}
