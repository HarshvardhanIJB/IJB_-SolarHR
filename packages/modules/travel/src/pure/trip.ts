import type { FlagCode } from '../constants';
import { daysBetween, isDate } from '@solarhr/module-expenses/pure';

/*
 * The arithmetic of a trip, pure: what a route costs by the entitlement of the grade, which choices
 * are above it, how many allowance days and hotel nights the dates give, and how much of an
 * estimate an advance may be. Every amount is integer paise. What a grade is entitled to arrives as
 * an `Entitlement` read from the rule pack; nothing here is a policy value.
 */

/** What a grade is entitled to, read from the rule pack for one date. */
export interface Entitlement {
  /** May this grade travel by this mode in this class without an exception? */
  classAllowed(mode: string, travelClass: string): boolean;
  /** Most per night for a hotel in a city of this class (0 = no hotel entitlement). */
  hotelCapPaise(cityClass: string): bigint;
  /** Daily allowance for a day in a city of this class. */
  allowancePaise(cityClass: string): bigint;
}

export interface Leg {
  legNo: number;
  fromCity: string;
  toCity: string;
  departOn: string;
  mode: string;
  travelClass: string;
  isReturn: boolean;
  fareEstimatePaise: bigint;
  hotelPerNightPaise: bigint;
  cityClass: string;
}

/** The days spent at one place: from the day a leg arrives until the next leg leaves. */
export interface Stay {
  legNo: number;
  city: string;
  cityClass: string;
  /** The day the leg leaves (the stay's first day). */
  from: string;
  /** The day the next leg leaves (not a night of this stay). */
  until: string;
  nights: number;
  /** Calendar days counted for the allowance: the nights, plus the day of the way back. */
  days: number;
  hotelPerNightPaise: bigint;
}

export interface ActualDates {
  startOn?: string | null | undefined;
  returnOn?: string | null | undefined;
}

/** The day `days` after a date (YYYY-MM-DD text; no time zone can move it). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

/** The nights from one date to another: each named by the date it begins. */
export function nightsBetween(from: string, to: string): string[] {
  const count = Math.max(0, daysBetween(from, to));
  return Array.from({ length: count }, (_, i) => addDays(from, i));
}

/** "Pune " and "pune" are the same city. */
export const normCity = (city: string): string => city.trim().replace(/\s+/g, ' ').toLowerCase();

export interface RouteIssue {
  code:
    | 'noLegs'
    | 'tooManyLegs'
    | 'badDate'
    | 'dateOrder'
    | 'noReturn'
    | 'returnNotLast'
    | 'oneReturn'
    | 'sameCity'
    | 'badFare';
  legNo?: number;
}

/** What is wrong with a route before it can be saved as complete (empty when it is fine). */
export function routeIssues(legs: readonly Leg[], max: number): RouteIssue[] {
  const issues: RouteIssue[] = [];
  if (legs.length === 0) return [{ code: 'noLegs' }];
  if (legs.length > max) issues.push({ code: 'tooManyLegs' });
  const sorted = [...legs].sort((a, b) => a.legNo - b.legNo);
  sorted.forEach((leg, i) => {
    if (!isDate(leg.departOn)) issues.push({ code: 'badDate', legNo: leg.legNo });
    const before = sorted[i - 1];
    if (before && isDate(before.departOn) && isDate(leg.departOn) && leg.departOn < before.departOn)
      issues.push({ code: 'dateOrder', legNo: leg.legNo });
    if (normCity(leg.fromCity) === normCity(leg.toCity))
      issues.push({ code: 'sameCity', legNo: leg.legNo });
    if (leg.fareEstimatePaise < 0n || leg.hotelPerNightPaise < 0n)
      issues.push({ code: 'badFare', legNo: leg.legNo });
  });
  const returns = sorted.filter((l) => l.isReturn);
  if (returns.length === 0) issues.push({ code: 'noReturn' });
  if (returns.length > 1) issues.push({ code: 'oneReturn' });
  if (returns.length === 1 && !sorted[sorted.length - 1]!.isReturn)
    issues.push({ code: 'returnNotLast' });
  return issues;
}

/**
 * The stays of a route, from its dates. A stay runs from the day its leg leaves until the day the next
 * leg leaves; the stay before the way back also counts the day of the return. When the traveller says
 * they actually left or returned on other days, the first and last stay follow those days.
 */
export function stays(legs: readonly Leg[], actual: ActualDates = {}): Stay[] {
  const sorted = [...legs].sort((a, b) => a.legNo - b.legNo);
  const out: Stay[] = [];
  sorted.forEach((leg, i) => {
    if (leg.isReturn) return;
    const next = sorted[i + 1];
    if (!next) return;
    const first = out.length === 0;
    const from = first && actual.startOn ? actual.startOn : leg.departOn;
    const until = next.isReturn && actual.returnOn ? actual.returnOn : next.departOn;
    const nights = Math.max(0, daysBetween(from, until));
    out.push({
      legNo: leg.legNo,
      city: leg.toCity,
      cityClass: leg.cityClass,
      from,
      until,
      nights,
      days: nights + (next.isReturn ? 1 : 0),
      hotelPerNightPaise: leg.hotelPerNightPaise,
    });
  });
  return out;
}

/** The nights the route spends in a city: the only nights a hotel bill there can be for. */
export function nightsIn(list: readonly Stay[], city: string): Set<string> {
  const wanted = normCity(city);
  return new Set(
    list.filter((s) => normCity(s.city) === wanted).flatMap((s) => nightsBetween(s.from, s.until)),
  );
}

export interface AllowanceLine {
  legNo: number;
  city: string;
  cityClass: string;
  from: string;
  until: string;
  days: number;
  ratePaise: bigint;
  amountPaise: bigint;
}

/** The daily allowance of each stay: days from the dates times the rate of the city class. Never typed. */
export function allowanceLines(list: readonly Stay[], ent: Entitlement): AllowanceLine[] {
  return list.map((stay) => {
    const rate = ent.allowancePaise(stay.cityClass);
    return {
      legNo: stay.legNo,
      city: stay.city,
      cityClass: stay.cityClass,
      from: stay.from,
      until: stay.until,
      days: stay.days,
      ratePaise: rate,
      amountPaise: rate * BigInt(stay.days),
    };
  });
}

export const sum = (values: Iterable<bigint>): bigint => {
  let total = 0n;
  for (const v of values) total += v;
  return total;
};

export interface Estimate {
  faresPaise: bigint;
  hotelPaise: bigint;
  allowancePaise: bigint;
  totalPaise: bigint;
  allowance: AllowanceLine[];
}

/** What the trip is expected to cost: fares as entered, hotel nights at the estimated rate, allowance by entitlement. */
export function estimateTrip(legs: readonly Leg[], ent: Entitlement): Estimate {
  const list = stays(legs);
  const allowance = allowanceLines(list, ent);
  const faresPaise = sum(legs.map((l) => l.fareEstimatePaise));
  const hotelPaise = sum(list.map((s) => s.hotelPerNightPaise * BigInt(s.nights)));
  const allowancePaise = sum(allowance.map((a) => a.amountPaise));
  return {
    faresPaise,
    hotelPaise,
    allowancePaise,
    totalPaise: faresPaise + hotelPaise + allowancePaise,
    allowance,
  };
}

export interface TripFlag {
  code: FlagCode;
  legNo?: number;
  overPaise?: bigint;
}

/** The choices above the entitlement: a mode or class the grade may not use, a hotel above the cap. */
export function entitlementFlags(legs: readonly Leg[], ent: Entitlement): TripFlag[] {
  const flags: TripFlag[] = [];
  for (const leg of [...legs].sort((a, b) => a.legNo - b.legNo)) {
    if (!ent.classAllowed(leg.mode, leg.travelClass))
      flags.push({ code: 'mode_class', legNo: leg.legNo });
  }
  for (const stay of stays(legs)) {
    if (stay.hotelPerNightPaise === 0n) continue;
    const cap = ent.hotelCapPaise(stay.cityClass);
    if (stay.hotelPerNightPaise > cap) {
      flags.push({
        code: 'hotel_cap',
        legNo: stay.legNo,
        overPaise: (stay.hotelPerNightPaise - cap) * BigInt(stay.nights),
      });
    }
  }
  return flags;
}

/** The most an advance may be: a whole-number percent of the estimate, in whole paise (rounded down). */
export function advanceLimit(estimatePaise: bigint, percent: number): bigint {
  const p = BigInt(Math.max(0, Math.min(100, Math.trunc(percent))));
  return (estimatePaise * p) / 100n;
}

/** An advance paid on `paidOn` is stale on `today` when it is older than `limitDays` (0 = never stale). */
export function isStale(paidOn: string, today: string, limitDays: number): boolean {
  return limitDays > 0 && daysBetween(paidOn, today) > limitDays;
}
