import { and, asc, eq, inArray } from '@solarhr/db/orm';
import {
  expenseBills,
  travelPayments,
  travelSettlementLines,
  travelSettlements,
  travelTrips,
} from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import type { TallyAddition, TallySource } from '@solarhr/module-expenses';
import type { TallyClaimVoucher } from '@solarhr/module-expenses/pure';
import { ADVANCE_LEDGER_KEY, ALLOWANCE_LEDGER_KEY } from './constants';
import { tripsResource } from './resources';

/*
 * A trip in the company's Tally file, beside the claims. One running account, "advances to staff",
 * carries each trip: the advance is paid into it; the settlement clears it against the expense ledgers
 * (each bill at what was counted, the daily allowance on its own ledger); the balance paid to the
 * traveller, a repayment from them or a recovery through salary brings it back. A settled trip leaves
 * nothing on it, to the paisa. Which ledger each is, is data (the expense ledger mapping). Claims of a
 * trip are never paid on the expense side, so nothing is posted twice.
 */

export const travelTallySource: TallySource = async (s, input, mapping) =>
  travelVouchers(s, input, mapping);

async function travelVouchers(
  s: ScopedSession,
  input: { from: string; to: string; legalEntityId: string },
  mapping: Parameters<TallySource>[2],
): Promise<TallyAddition> {
  // The exporter's own scope, as for the claims of the same file.
  const scope = await s.where(tripsResource, 'expenses.export.tally');
  const trips = await s.tx
    .select()
    .from(travelTrips)
    .where(and(scope, eq(travelTrips.legalEntityId, input.legalEntityId)))
    .orderBy(asc(travelTrips.serial));
  const vouchers: TallyClaimVoucher[] = [];
  const missing = new Set<string>();
  if (trips.length === 0) return { vouchers, missing: [] };
  const ids = trips.map((t) => t.id);
  const payments = await s.tx
    .select()
    .from(travelPayments)
    .where(inArray(travelPayments.tripId, ids))
    .orderBy(asc(travelPayments.paidOn), asc(travelPayments.createdAt));
  const settlements = await s.tx
    .select()
    .from(travelSettlements)
    .where(inArray(travelSettlements.tripId, ids));
  const lines = await s.tx
    .select()
    .from(travelSettlementLines)
    .where(inArray(travelSettlementLines.tripId, ids))
    .orderBy(asc(travelSettlementLines.lineNo));
  const billIds = lines.map((l) => l.billId).filter((id): id is string => id !== null);
  const bills = billIds.length
    ? await s.tx.select().from(expenseBills).where(inArray(expenseBills.id, billIds))
    : [];
  const inPeriod = (date: string) => date >= input.from && date <= input.to;
  const ledger = (key: string, date: string): string => {
    const found = mapping.ledgerOn(key, date);
    if (!found) missing.add(key);
    return found ?? '';
  };

  for (const trip of trips) {
    const serial = trip.serial ?? trip.id;
    const own = payments.filter((p) => p.tripId === trip.id);
    // Numbered over all of a trip's payments, so a number does not depend on the period asked for.
    let n = 0;
    for (const payment of own) {
      const isAdvance = payment.kind === 'advance';
      if (!isAdvance) n += 1;
      if (!inPeriod(payment.paidOn)) continue;
      const date = payment.paidOn;
      const money = ledger(`credit:${payment.mode}`, date);
      const advances = ledger(ADVANCE_LEDGER_KEY, date);
      // Money to the traveller goes into the account; money from them (or out of salary) comes back off it.
      const toTraveller = isAdvance || payment.kind === 'balance';
      vouchers.push({
        type: toTraveller ? 'Payment' : payment.kind === 'payroll' ? 'Journal' : 'Receipt',
        number: isAdvance ? `${serial}-ADV` : `${serial}-PAY-${n}`,
        date,
        narration: isAdvance
          ? `Travel advance ${serial}`
          : payment.kind === 'balance'
            ? `Travel balance paid ${serial}`
            : payment.kind === 'payroll'
              ? `Travel advance recovered from salary ${serial}`
              : `Travel advance repaid ${serial}`,
        debits: [
          { ledger: toTraveller ? advances : money, amount: payment.amountPaise, costCentre: null },
        ],
        creditLedger: toTraveller ? money : advances,
      });
    }
    const settlement = settlements.find((x) => x.tripId === trip.id);
    if (!settlement || !inPeriod(settlement.confirmedOn) || settlement.actualsPaise === 0n)
      continue;
    const date = settlement.confirmedOn;
    const grouped = new Map<
      string,
      { ledger: string; costCentre: string | null; amount: bigint }
    >();
    for (const line of lines.filter((l) => l.settlementId === settlement.id)) {
      if (line.payablePaise === 0n) continue;
      const bill = bills.find((b) => b.id === line.billId);
      const key = line.kind === 'allowance' ? ALLOWANCE_LEDGER_KEY : bill!.categoryCode;
      const name = ledger(key, date);
      const costCentre = bill?.costCentreCode ? mapping.costCentreName(bill.costCentreCode) : null;
      const at = `${name}|${costCentre ?? ''}`;
      const entry = grouped.get(at) ?? { ledger: name, costCentre, amount: 0n };
      entry.amount += line.payablePaise;
      grouped.set(at, entry);
    }
    const debits = [...grouped.values()];
    if (debits.reduce((acc, d) => acc + d.amount, 0n) !== settlement.actualsPaise)
      throw new ConflictError('errors.expenses.tallyMismatch');
    vouchers.push({
      type: 'Journal',
      number: `${serial}-SET`,
      date,
      narration: `Travel settlement ${serial}`,
      debits,
      creditLedger: ledger(ADVANCE_LEDGER_KEY, date),
    });
  }
  return { vouchers, missing: [...missing] };
}
