import type { ActualsTrigger, BillKind, LineResult } from '../constants';
import {
  allowanceLines,
  nightsBetween,
  nightsIn,
  normCity,
  stays,
  sum,
  type ActualDates,
  type AllowanceLine,
  type Entitlement,
  type Leg,
  type TripFlag,
} from './trip';

/*
 * Settlement, pure: the approved bills of the actuals claim, each at no more than the entitlement
 * lets it count for, plus the daily allowance from the dates, against the advance. Balance =
 * actuals − advance: positive is paid to the person, negative is recovered from them. A trip is
 * settled when what was paid and recovered brings the balance to exactly zero.
 */

export interface BillFacts {
  kind: BillKind;
  mode?: string | null | undefined;
  travelClass?: string | null | undefined;
  city?: string | null | undefined;
  /** A stay: the date it began and the date it ended. */
  checkIn?: string | null | undefined;
  checkOut?: string | null | undefined;
  /** Class of the city of a stay, by the pack (the service reads it). */
  cityClass?: string | null | undefined;
}

export interface ActualBill {
  billId: string;
  lineNo: number;
  /** The kind the bill's category implies (a fare or lodging category must carry facts of that kind). */
  categoryKind: BillKind;
  claimedPaise: bigint;
  /** What the verifier accepted (the claimed amount when nobody reduced it). */
  acceptedPaise: bigint;
  facts: BillFacts | null;
}

export interface SettledLine {
  lineNo: number;
  kind: 'bill' | 'allowance';
  billId: string | null;
  result: LineResult;
  claimedPaise: bigint;
  acceptedPaise: bigint;
  /** The most the entitlement lets this line count for (null when it has no cap). */
  limitPaise: bigint | null;
  payablePaise: bigint;
  detail: Record<string, string | number | boolean | null>;
}

export interface SettlementInput {
  legs: readonly Leg[];
  /** What the approved request covered: the flags raised at submission, when the exception was approved. */
  approvedFlags: readonly TripFlag[];
  ent: Entitlement;
  bills: readonly ActualBill[];
  advancePaise: bigint;
  actual: ActualDates;
  /** A cancelled trip earns no allowance. */
  cancelled: boolean;
}

export interface Settlement {
  lines: SettledLine[];
  billsPaise: bigint;
  allowancePaise: bigint;
  actualsPaise: bigint;
  advancePaise: bigint;
  /** Actuals − advance. */
  balancePaise: bigint;
  allowance: AllowanceLine[];
}

const key = (mode: string | null | undefined, travelClass: string | null | undefined) =>
  `${mode ?? ''}/${travelClass ?? ''}`;

/**
 * Counts every bill and every allowance day. A bill within the entitlement counts in full; a bill above it
 * counts up to the cap, or, where the approved request had an exception for that mode and class or for that
 * city's hotel, up to what was approved. A fare of a mode or class the grade may not use counts for nothing
 * unless the request was approved with it. A fare or lodging bill with no facts counts for nothing until it has them.
 */
export function settle(input: SettlementInput): Settlement {
  const { ent } = input;
  // What an approved exception covers: fare budgets per mode and class, hotel rate per city.
  const fareBudget = new Map<string, bigint>();
  const hotelRate = new Map<string, bigint>();
  const legs = [...input.legs].sort((a, b) => a.legNo - b.legNo);
  for (const flag of input.approvedFlags) {
    const leg = legs.find((l) => l.legNo === flag.legNo);
    if (!leg) continue;
    if (flag.code === 'mode_class') {
      const k = key(leg.mode, leg.travelClass);
      fareBudget.set(k, (fareBudget.get(k) ?? 0n) + leg.fareEstimatePaise);
    }
    if (flag.code === 'hotel_cap') {
      const k = normCity(leg.toCity);
      const rate = hotelRate.get(k) ?? 0n;
      if (leg.hotelPerNightPaise > rate) hotelRate.set(k, leg.hotelPerNightPaise);
    }
  }

  const lines: SettledLine[] = [];
  let lineNo = 0;
  const route = stays(input.legs, input.actual);
  // A night is paid for once, however many bills name it.
  const paidNights = new Set<string>();
  for (const bill of [...input.bills].sort((a, b) => a.lineNo - b.lineNo)) {
    lineNo += 1;
    const base = {
      lineNo,
      kind: 'bill' as const,
      billId: bill.billId,
      claimedPaise: bill.claimedPaise,
      acceptedPaise: bill.acceptedPaise,
    };
    const f = bill.facts;
    const accepted = bill.acceptedPaise;
    if (accepted === 0n) {
      lines.push({
        ...base,
        result: 'unchecked',
        limitPaise: null,
        payablePaise: 0n,
        detail: { bill: bill.lineNo },
      });
      continue;
    }
    // A fare or hotel category asks for facts of that kind: a bill moved there after it was described as
    // something else is not yet checkable, and counts for nothing.
    if (bill.categoryKind !== 'other' && f?.kind !== bill.categoryKind) {
      lines.push({
        ...base,
        result: 'facts_missing',
        limitPaise: null,
        payablePaise: 0n,
        detail: { bill: bill.lineNo },
      });
      continue;
    }
    if (!f || f.kind === 'other') {
      lines.push({
        ...base,
        result: 'unchecked',
        limitPaise: null,
        payablePaise: accepted,
        detail: { bill: bill.lineNo },
      });
      continue;
    }
    if (f.kind === 'fare') {
      if (ent.classAllowed(f.mode ?? '', f.travelClass ?? '')) {
        lines.push({
          ...base,
          result: 'within',
          limitPaise: null,
          payablePaise: accepted,
          detail: { bill: bill.lineNo, mode: f.mode ?? null, class: f.travelClass ?? null },
        });
        continue;
      }
      const k = key(f.mode, f.travelClass);
      const budget = fareBudget.get(k);
      if (budget === undefined) {
        lines.push({
          ...base,
          result: 'not_entitled',
          limitPaise: 0n,
          payablePaise: 0n,
          detail: { bill: bill.lineNo, mode: f.mode ?? null, class: f.travelClass ?? null },
        });
        continue;
      }
      const payable = accepted < budget ? accepted : budget;
      fareBudget.set(k, budget - payable);
      lines.push({
        ...base,
        result: payable === accepted ? 'covered' : 'capped',
        limitPaise: budget,
        payablePaise: payable,
        detail: { bill: bill.lineNo, mode: f.mode ?? null, class: f.travelClass ?? null },
      });
      continue;
    }
    // A stay: the cap per night of the city's class, or the approved rate where an exception covers the
    // city, times the nights of the bill that the route actually spent there and no earlier bill took.
    const there = nightsIn(route, f.city ?? '');
    const counted = nightsBetween(f.checkIn ?? '', f.checkOut ?? '').filter(
      (night) => there.has(night) && !paidNights.has(night),
    );
    for (const night of counted) paidNights.add(night);
    const nights = BigInt(counted.length);
    const cap = ent.hotelCapPaise(f.cityClass ?? 'C');
    const approved = hotelRate.get(normCity(f.city ?? '')) ?? 0n;
    const perNight = approved > cap ? approved : cap;
    const limit = perNight * nights;
    const payable = accepted < limit ? accepted : limit;
    lines.push({
      ...base,
      result: payable === accepted ? (approved > cap ? 'covered' : 'within') : 'capped',
      limitPaise: limit,
      payablePaise: payable,
      detail: {
        bill: bill.lineNo,
        city: f.city ?? null,
        nights: counted.length,
        perNightLimit: perNight.toString(),
      },
    });
  }

  const allowance = input.cancelled
    ? []
    : allowanceLines(stays(input.legs, input.actual), ent).filter((a) => a.days > 0);
  for (const a of allowance) {
    lineNo += 1;
    lines.push({
      lineNo,
      kind: 'allowance',
      billId: null,
      result: 'allowance',
      claimedPaise: a.amountPaise,
      acceptedPaise: a.amountPaise,
      limitPaise: null,
      payablePaise: a.amountPaise,
      detail: {
        city: a.city,
        cityClass: a.cityClass,
        from: a.from,
        until: a.until,
        days: a.days,
        rate: a.ratePaise.toString(),
      },
    });
  }

  const billsPaise = sum(lines.filter((l) => l.kind === 'bill').map((l) => l.payablePaise));
  const allowancePaise = sum(allowance.map((a) => a.amountPaise));
  const actualsPaise = billsPaise + allowancePaise;
  return {
    lines,
    billsPaise,
    allowancePaise,
    actualsPaise,
    advancePaise: input.advancePaise,
    balancePaise: actualsPaise - input.advancePaise,
    allowance,
  };
}

/**
 * Why actuals go back to the approving manager before finance sees them: the days travelled fall outside
 * the approved dates, the actuals pass the approved estimate by more than the tolerance, or nothing but
 * the daily allowance is claimed (no bill shows the trip happened, so a person has to say so).
 */
export function actualsTriggers(input: {
  cancelled: boolean;
  startsOn: string | null;
  endsOn: string | null;
  startOn: string | null;
  returnOn: string | null;
  billsPaise: bigint;
  allowancePaise: bigint;
  estimatePaise: bigint;
  tolerancePercent: number;
}): ActualsTrigger[] {
  const out: ActualsTrigger[] = [];
  const early = Boolean(input.startOn && input.startsOn && input.startOn < input.startsOn);
  const late = Boolean(input.returnOn && input.endsOn && input.returnOn > input.endsOn);
  if (!input.cancelled && (early || late)) out.push('dates');
  const percent = BigInt(Math.max(0, Math.trunc(input.tolerancePercent)));
  const limit = input.estimatePaise + (input.estimatePaise * percent) / 100n;
  if (input.billsPaise + input.allowancePaise > limit) out.push('over_estimate');
  if (input.billsPaise === 0n && input.allowancePaise > 0n) out.push('allowance_only');
  return out;
}

export interface Position {
  /** Balance still to pay to the person (positive) or to recover from them (negative); zero when settled. */
  outstandingPaise: bigint;
  paidToPersonPaise: bigint;
  recoveredPaise: bigint;
}

/**
 * Where the balance stands after the payments recorded so far: `balance − paid to the person + what the
 * person gave back`. A trip is settled exactly when it is zero.
 */
export function positionOf(
  balancePaise: bigint,
  payments: readonly { kind: string; amountPaise: bigint }[],
): Position {
  const paid = sum(payments.filter((p) => p.kind === 'balance').map((p) => p.amountPaise));
  const recovered = sum(
    payments
      .filter((p) => p.kind === 'repayment' || p.kind === 'payroll')
      .map((p) => p.amountPaise),
  );
  return {
    outstandingPaise: balancePaise - paid + recovered,
    paidToPersonPaise: paid,
    recoveredPaise: recovered,
  };
}

/** Why a payment of this kind and amount is refused now (null when it fits what is outstanding). */
export function refusePayment(
  kind: 'balance' | 'repayment' | 'payroll',
  amountPaise: bigint,
  outstandingPaise: bigint,
): 'nothing' | 'tooMuch' | 'wrongWay' | null {
  if (amountPaise <= 0n) return 'nothing';
  if (kind === 'balance') {
    if (outstandingPaise <= 0n) return 'wrongWay';
    return amountPaise > outstandingPaise ? 'tooMuch' : null;
  }
  if (outstandingPaise >= 0n) return 'wrongWay';
  return amountPaise > -outstandingPaise ? 'tooMuch' : null;
}
