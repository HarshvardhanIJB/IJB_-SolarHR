import { ScopedSession, ValidationError, getFieldCipher, systemActor } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import { evaluateLookup, type Resolution, type RuleBook } from '@solarhr/rules';
import { COUNTRY, POLICY_PACK, type BillKind } from './constants';
import { normCity, type Entitlement } from './pure';

/*
 * Reading the travel policy. Every number comes from the rule version in force on the date asked for
 * (the rules studio is the only place they are edited). The functions here are pure over a
 * `RuleBook`; `policyBook` loads the organisation's book. Policy is not personal data, so the module
 * reads the book as the system, after its own permission checks.
 */

export function policyBook(s: ScopedSession): Promise<RuleBook> {
  const system = new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());
  return loadRuleBook(system);
}

export function resolvePolicy(book: RuleBook, date: string): Resolution | null {
  try {
    return book.resolve(POLICY_PACK, { date, scope: { country: COUNTRY } });
  } catch {
    return null;
  }
}

const whole = (r: { n: bigint; d: bigint }): number => Number(r.n / r.d);

/**
 * The policy money is decided by, or a refusal. Everywhere a trip is submitted, its bills are classed or
 * its settlement is confirmed, a policy that cannot be read must stop the step: without it a hotel bill
 * would have no category that marks it as one and would be paid in full. (The readers below fall back to
 * "nothing allowed" for the screens; none of them may decide money by itself.)
 */
export function requirePolicy(book: RuleBook, date: string): Resolution {
  const resolution = resolvePolicy(book, date);
  if (!resolution) throw new ValidationError('errors.travel.noPolicy');
  try {
    for (const field of ['fare_categories', 'stay_categories'])
      if (
        !resolution
          .text(field)
          .split(',')
          .some((code) => code.trim())
      )
        throw new Error(`${field} is empty`);
    for (const field of ['advance_max_percent', 'advance_stale_days', 'actuals_tolerance_percent'])
      resolution.count(field);
    for (const field of ['class_allowed', 'hotel_cap_per_night', 'daily_allowance', 'city_class'])
      resolution.lookup(field);
  } catch {
    throw new ValidationError('errors.travel.noPolicy');
  }
  return resolution;
}

function lookupValue(resolution: Resolution, field: string, keys: string[]) {
  return evaluateLookup(resolution.lookup(field), keys);
}

/** What a grade is entitled to on a date: a grade with no row falls to the table defaults (nothing allowed, no hotel, no allowance). */
export function readEntitlement(
  resolution: Resolution | null,
  gradeCode: string | null,
): Entitlement {
  const grade = gradeCode ?? '';
  const none = {
    classAllowed: () => false,
    hotelCapPaise: () => 0n,
    allowancePaise: () => 0n,
  };
  if (!resolution) return none;
  const money = (field: string, cityClass: string): bigint => {
    try {
      const v = lookupValue(resolution, field, [grade, cityClass]);
      return v.t === 'money' ? v.v : 0n;
    } catch {
      return 0n;
    }
  };
  return {
    classAllowed: (mode, travelClass) => {
      try {
        const v = lookupValue(resolution, 'class_allowed', [grade, mode, travelClass]);
        return v.t === 'boolean' ? v.v : false;
      } catch {
        return false;
      }
    },
    hotelCapPaise: (cityClass) => money('hotel_cap_per_night', cityClass),
    allowancePaise: (cityClass) => money('daily_allowance', cityClass),
  };
}

/** Class (A, B, C) of a city; a city with no row takes the table's default, and with none at all, C. */
export function readCityClass(resolution: Resolution | null, city: string): string {
  if (!resolution) return 'C';
  try {
    const v = lookupValue(resolution, 'city_class', [normCity(city)]);
    return v.t === 'text' && v.v ? v.v.trim().toUpperCase() : 'C';
  } catch {
    return 'C';
  }
}

/** The cities the pack names, with their class, for the screens. */
export function listCities(resolution: Resolution | null): { city: string; cityClass: string }[] {
  if (!resolution) return [];
  try {
    return resolution
      .lookup('city_class')
      .rows.map((r) => ({ city: r.keys[0] ?? '', cityClass: r.value.trim().toUpperCase() }))
      .filter((r) => r.city !== '')
      .sort((a, b) => (a.city < b.city ? -1 : 1));
  } catch {
    return [];
  }
}

export interface AdvancePolicy {
  maxPercent: number;
  staleDays: number;
}

export function readAdvancePolicy(resolution: Resolution | null): AdvancePolicy {
  if (!resolution) return { maxPercent: 0, staleDays: 0 };
  const count = (field: string): number => {
    try {
      return whole(resolution.count(field));
    } catch {
      return 0;
    }
  };
  return { maxPercent: count('advance_max_percent'), staleDays: count('advance_stale_days') };
}

/** How far above the approved estimate the actuals may go without going back to the manager. */
export function readTolerance(resolution: Resolution | null): number {
  if (!resolution) return 0;
  try {
    return whole(resolution.count('actuals_tolerance_percent'));
  } catch {
    return 0;
  }
}

const codes = (resolution: Resolution | null, field: string): string[] => {
  if (!resolution) return [];
  try {
    return resolution
      .text(field)
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
};

/** The kind a bill's expense category implies: fares and hotel stays are checked against the entitlement, the rest are not. */
export function kindOfCategory(resolution: Resolution | null, categoryCode: string): BillKind {
  if (codes(resolution, 'fare_categories').includes(categoryCode)) return 'fare';
  if (codes(resolution, 'stay_categories').includes(categoryCode)) return 'stay';
  return 'other';
}

export function categoryKinds(resolution: Resolution | null): { fare: string[]; stay: string[] } {
  return { fare: codes(resolution, 'fare_categories'), stay: codes(resolution, 'stay_categories') };
}
