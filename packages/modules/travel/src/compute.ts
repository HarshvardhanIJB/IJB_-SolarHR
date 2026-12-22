import { ValidationError, type ScopedSession } from '@solarhr/core';
import { isDate, orgToday, ownPerson, seatOn } from '@solarhr/module-expenses';
import type { Resolution } from '@solarhr/rules';
import {
  CITY_CLASSES,
  MAX_LEGS,
  MODES,
  PURPOSE_MAX,
  TRAVEL_MODES,
  VISIT_KINDS,
  type TravelMode,
  type VisitKind,
} from './constants';
import { now as clockNow } from './clock';
import {
  listCities,
  policyBook,
  readAdvancePolicy,
  readCityClass,
  readEntitlement,
  resolvePolicy,
  categoryKinds,
  type AdvancePolicy,
} from './policy';
import {
  advanceLimit,
  entitlementFlags,
  estimateTrip,
  isStale,
  routeIssues,
  stays,
  type Entitlement,
  type Estimate,
  type Leg,
  type RouteIssue,
  type Stay,
  type TripFlag,
} from './pure';
import { unsettledAdvances, type UnsettledAdvance } from './unsettled';

/*
 * Working out a trip from what the traveller chose: the legs with the class of each city, the
 * estimate, the choices above the entitlement, how much of an advance is allowed and whether an
 * older advance is still open. Nothing is written here; the same figures are shown while the
 * request is being made and checked again when it is saved and submitted.
 */

export interface LegInput {
  fromCity: string;
  toCity: string;
  departOn: string;
  mode: string;
  travelClass: string;
  isReturn: boolean;
  fareEstimatePaise: bigint;
  hotelPerNightPaise: bigint;
}

export interface TripInput {
  purpose: string;
  visitKind: string;
  legs: LegInput[];
  advanceRequestedPaise: bigint;
  exceptionReason?: string | null | undefined;
}

const CITY_MAX = 60;

/** Refuses what no route can be: wrong shapes, unknown modes or classes. Dates of the route are checked by `routeIssues`. */
export function validateInput(input: TripInput): void {
  const purpose = input.purpose.trim();
  if (purpose.length < 3 || purpose.length > PURPOSE_MAX)
    throw new ValidationError('errors.travel.purposeLength');
  if (!(VISIT_KINDS as readonly string[]).includes(input.visitKind))
    throw new ValidationError('errors.travel.badVisitKind');
  if (input.legs.length === 0) throw new ValidationError('errors.travel.noLegs');
  if (input.legs.length > MAX_LEGS) throw new ValidationError('errors.travel.tooManyLegs');
  for (const leg of input.legs) {
    for (const city of [leg.fromCity, leg.toCity]) {
      const c = city.trim();
      if (c.length < 2 || c.length > CITY_MAX) throw new ValidationError('errors.travel.badCity');
    }
    if (!(MODES as readonly string[]).includes(leg.mode))
      throw new ValidationError('errors.travel.badMode');
    if (!(TRAVEL_MODES[leg.mode as TravelMode] as readonly string[]).includes(leg.travelClass))
      throw new ValidationError('errors.travel.badClass');
    if (leg.fareEstimatePaise < 0n || leg.hotelPerNightPaise < 0n)
      throw new ValidationError('errors.travel.badAmount');
    if (leg.fareEstimatePaise > 100_000_000_000n || leg.hotelPerNightPaise > 100_000_000_000n)
      throw new ValidationError('errors.travel.badAmount');
    if (leg.isReturn && leg.hotelPerNightPaise !== 0n)
      throw new ValidationError('errors.travel.noHotelOnReturn');
  }
  if (input.advanceRequestedPaise < 0n || input.advanceRequestedPaise > 100_000_000_000n)
    throw new ValidationError('errors.travel.badAmount');
}

export interface Computed {
  date: string;
  gradeCode: string | null;
  resolution: Resolution | null;
  versionIds: string[];
  ent: Entitlement;
  legs: Leg[];
  stays: Stay[];
  estimate: Estimate;
  flags: TripFlag[];
  issues: RouteIssue[];
  advance: AdvancePolicy & { limitPaise: bigint; requestedPaise: bigint };
  stale: UnsettledAdvance | null;
  startsOn: string | null;
  endsOn: string | null;
}

/** Everything derived from a trip's input for a person with a grade, as of `today`. */
export async function computeTrip(
  s: ScopedSession,
  personId: string,
  input: TripInput,
  today: string,
  gradeCode: string | null,
): Promise<Computed> {
  const dates = input.legs.map((l) => l.departOn).filter(isDate);
  const startsOn = dates.length > 0 ? [...dates].sort()[0]! : null;
  const date = startsOn ?? today;
  const book = await policyBook(s);
  const resolution = resolvePolicy(book, date);
  const ent = readEntitlement(resolution, gradeCode);
  const legs: Leg[] = input.legs.map((l, i) => ({
    legNo: i + 1,
    fromCity: l.fromCity.trim(),
    toCity: l.toCity.trim(),
    departOn: l.departOn,
    mode: l.mode,
    travelClass: l.travelClass,
    isReturn: l.isReturn,
    fareEstimatePaise: l.fareEstimatePaise,
    hotelPerNightPaise: l.isReturn ? 0n : l.hotelPerNightPaise,
    cityClass: readCityClass(resolution, l.toCity),
  }));
  const issues = routeIssues(legs, MAX_LEGS);
  const complete = issues.length === 0;
  const estimate = estimateTrip(complete ? legs : legs.filter((l) => !l.isReturn), ent);
  const flags = entitlementFlags(legs, ent);
  const policy = readAdvancePolicy(resolution);
  const limitPaise = advanceLimit(estimate.totalPaise, policy.maxPercent);
  let stale: UnsettledAdvance | null = null;
  if (input.advanceRequestedPaise > 0n && policy.staleDays > 0) {
    const open = await unsettledAdvances(s, personId, today);
    stale = open.find((a) => isStale(a.paidOn, today, policy.staleDays)) ?? null;
    if (stale) flags.push({ code: 'stale_advance' });
  }
  const returnLeg = legs.find((l) => l.isReturn);
  return {
    date,
    gradeCode,
    resolution,
    versionIds: resolution ? [resolution.versionId] : [],
    ent,
    legs,
    stays: complete ? stays(legs) : [],
    estimate,
    flags,
    issues,
    advance: { ...policy, limitPaise, requestedPaise: input.advanceRequestedPaise },
    stale,
    startsOn,
    endsOn: returnLeg?.departOn ?? null,
  };
}

/** The traveller's own person, grade and the date today, as of the module's clock. */
export async function travellerContext(s: ScopedSession, at: Date = clockNow()) {
  const own = await ownPerson(s);
  const today = await orgToday(s, at);
  const seat = await seatOn(s, own.personId, today);
  return { own, today, seat };
}

// ---------------------------------------------------------------------------------------------
// What the screens show beside each choice

export interface PreviewLeg {
  legNo: number;
  cityClass: string;
  entitled: boolean;
  hotelCapPaise: string;
  hotelOverPaise: string;
  nights: number;
  days: number;
  allowanceRatePaise: string;
  allowancePaise: string;
}

export interface TripPreview {
  date: string;
  gradeCode: string | null;
  legs: PreviewLeg[];
  faresPaise: string;
  hotelPaise: string;
  allowancePaise: string;
  estimatePaise: string;
  advanceMaxPercent: number;
  advanceLimitPaise: string;
  flags: { code: string; legNo: number | null; overPaise: string | null }[];
  stale: { serial: string | null; paidOn: string } | null;
  issues: { code: string; legNo: number | null }[];
  needsReason: boolean;
  advanceTooHigh: boolean;
}

export function previewOf(c: Computed): TripPreview {
  return {
    date: c.date,
    gradeCode: c.gradeCode,
    legs: c.legs.map((leg) => {
      const stay = c.stays.find((x) => x.legNo === leg.legNo);
      const cap = c.ent.hotelCapPaise(leg.cityClass);
      const flag = c.flags.find((f) => f.code === 'hotel_cap' && f.legNo === leg.legNo);
      const rate = leg.isReturn ? 0n : c.ent.allowancePaise(leg.cityClass);
      return {
        legNo: leg.legNo,
        cityClass: leg.cityClass,
        entitled: c.ent.classAllowed(leg.mode, leg.travelClass),
        hotelCapPaise: cap.toString(),
        hotelOverPaise: (flag?.overPaise ?? 0n).toString(),
        nights: stay?.nights ?? 0,
        days: stay?.days ?? 0,
        allowanceRatePaise: rate.toString(),
        allowancePaise: (rate * BigInt(stay?.days ?? 0)).toString(),
      };
    }),
    faresPaise: c.estimate.faresPaise.toString(),
    hotelPaise: c.estimate.hotelPaise.toString(),
    allowancePaise: c.estimate.allowancePaise.toString(),
    estimatePaise: c.estimate.totalPaise.toString(),
    advanceMaxPercent: c.advance.maxPercent,
    advanceLimitPaise: c.advance.limitPaise.toString(),
    flags: c.flags.map((f) => ({
      code: f.code,
      legNo: f.legNo ?? null,
      overPaise: f.overPaise === undefined ? null : f.overPaise.toString(),
    })),
    stale: c.stale ? { serial: c.stale.serial, paidOn: c.stale.paidOn } : null,
    issues: c.issues.map((i) => ({ code: i.code, legNo: i.legNo ?? null })),
    needsReason: c.flags.length > 0,
    advanceTooHigh: c.advance.requestedPaise > c.advance.limitPaise,
  };
}

/** The numbers of a request as it stands, for the live summary (nothing is saved). */
export async function previewTrip(s: ScopedSession, input: TripInput): Promise<TripPreview> {
  validateInput(input);
  const { own, today, seat } = await travellerContext(s);
  return previewOf(await computeTrip(s, own.personId, input, today, seat?.gradeCode ?? null));
}

export interface EntitlementView {
  date: string;
  gradeCode: string | null;
  modes: { mode: string; classes: { travelClass: string; allowed: boolean }[] }[];
  cityClasses: { cityClass: string; hotelCapPaise: string; allowancePaise: string }[];
  cities: { city: string; cityClass: string }[];
  advanceMaxPercent: number;
  advanceStaleDays: number;
  fareCategories: string[];
  stayCategories: string[];
  /** The traveller's unsettled advances that are older than the limit. */
  staleAdvances: UnsettledAdvance[];
}

/** What the traveller's grade allows on a date, for the options of the request form. */
export async function describeEntitlement(
  s: ScopedSession,
  options: { date?: string | undefined } = {},
): Promise<EntitlementView> {
  const { own, today, seat } = await travellerContext(s);
  const date = options.date && isDate(options.date) ? options.date : today;
  const book = await policyBook(s);
  const resolution = resolvePolicy(book, date);
  const ent = readEntitlement(resolution, seat?.gradeCode ?? null);
  const policy = readAdvancePolicy(resolution);
  const kinds = categoryKinds(resolution);
  const open = await unsettledAdvances(s, own.personId, today);
  return {
    date,
    gradeCode: seat?.gradeCode ?? null,
    modes: MODES.map((mode) => ({
      mode,
      classes: TRAVEL_MODES[mode].map((travelClass) => ({
        travelClass,
        allowed: ent.classAllowed(mode, travelClass),
      })),
    })),
    cityClasses: CITY_CLASSES.map((cityClass) => ({
      cityClass,
      hotelCapPaise: ent.hotelCapPaise(cityClass).toString(),
      allowancePaise: ent.allowancePaise(cityClass).toString(),
    })),
    cities: listCities(resolution),
    advanceMaxPercent: policy.maxPercent,
    advanceStaleDays: policy.staleDays,
    fareCategories: kinds.fare,
    stayCategories: kinds.stay,
    staleAdvances: open.filter((a) => isStale(a.paidOn, today, policy.staleDays)),
  };
}

export type { VisitKind };
