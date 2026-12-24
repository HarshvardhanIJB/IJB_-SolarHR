import type { ScopedSession } from '@solarhr/core';
import { ledgerFor } from '@solarhr/module-leave';

/*
 * Opening and closing leave balances of a period by leave type, in thousandths of a day. The one
 * place the muster gets them from: it is to be replaced by the leave module's own
 * `periodBalances(s, { personIds, from, to })` when that exists, so that no two screens can differ.
 */

export interface PeriodBalance {
  /** By leave type code. */
  opening: Record<string, number>;
  closing: Record<string, number>;
}

export async function periodBalances(
  s: ScopedSession,
  input: {
    personIds: readonly string[];
    types: readonly { id: string; code: string }[];
    from: string;
    to: string;
  },
): Promise<Map<string, PeriodBalance>> {
  const out = new Map<string, PeriodBalance>();
  for (const personId of input.personIds) {
    const balance: PeriodBalance = { opening: {}, closing: {} };
    for (const type of input.types) {
      for (const line of await ledgerFor(s, { personId, leaveTypeId: type.id })) {
        if (line.effectiveOn < input.from)
          balance.opening[type.code] = (balance.opening[type.code] ?? 0) + line.milliDays;
        if (line.effectiveOn <= input.to)
          balance.closing[type.code] = (balance.closing[type.code] ?? 0) + line.milliDays;
      }
    }
    out.set(personId, balance);
  }
  return out;
}
