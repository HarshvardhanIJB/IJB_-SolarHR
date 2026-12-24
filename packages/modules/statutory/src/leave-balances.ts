import type { ScopedSession } from '@solarhr/core';
import * as leave from '@solarhr/module-leave';
import { ledgerFor } from '@solarhr/module-leave';

/*
 * Opening and closing leave balances of a period by leave type, in thousandths of a day. The one
 * place the muster gets them from: the leave module's own `periodBalances` once it exports it, so
 * that no two screens can differ; until then the sum of each person's ledger. A type with no entries
 * has no row, which is nil.
 */

export interface PeriodBalance {
  /** By leave type code. */
  opening: Record<string, number>;
  closing: Record<string, number>;
}

type FromLeave = (
  s: ScopedSession,
  input: { personIds: readonly string[]; from: string; to: string },
) => Promise<
  readonly { personId: string; typeCode: string; openingMilli: number; closingMilli: number }[]
>;
const fromLeave = (leave as unknown as { periodBalances?: FromLeave }).periodBalances;

export async function periodBalances(
  s: ScopedSession,
  input: {
    personIds: readonly string[];
    types: readonly { id: string; code: string }[];
    from: string;
    to: string;
  },
): Promise<Map<string, PeriodBalance>> {
  const out = new Map<string, PeriodBalance>(
    input.personIds.map((id) => [id, { opening: {}, closing: {} }]),
  );
  if (input.personIds.length === 0) return out;
  if (fromLeave) {
    for (const row of await fromLeave(s, {
      personIds: input.personIds,
      from: input.from,
      to: input.to,
    })) {
      const balance = out.get(row.personId);
      if (!balance) continue;
      balance.opening[row.typeCode] = row.openingMilli;
      balance.closing[row.typeCode] = row.closingMilli;
    }
    return out;
  }
  for (const personId of input.personIds) {
    const balance = out.get(personId)!;
    for (const type of input.types) {
      for (const line of await ledgerFor(s, { personId, leaveTypeId: type.id })) {
        if (line.effectiveOn < input.from)
          balance.opening[type.code] = (balance.opening[type.code] ?? 0) + line.milliDays;
        if (line.effectiveOn <= input.to)
          balance.closing[type.code] = (balance.closing[type.code] ?? 0) + line.milliDays;
      }
    }
  }
  return out;
}
