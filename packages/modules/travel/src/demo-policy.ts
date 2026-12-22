import type { RuleVersion } from '@solarhr/rules';
import {
  CITY_CLASS_DIMENSION,
  CITY_DIMENSION,
  CLASS_DIMENSION,
  COUNTRY,
  GRADE_DIMENSION,
  MODES,
  MODE_DIMENSION,
  POLICY_PACK,
  TRAVEL_MODES,
} from './constants';

/*
 * INVENTED demo entitlements for the demo organisation: these numbers and cities belong to no real
 * company's policy; they exist so every screen has data. The company enters its own in the rules
 * studio. The demo version is seeded approved, unverified, with source "demo", and replaced by new
 * versions, never edited.
 */

export const DEMO_EFFECTIVE_FROM = '2026-04-01';
export const DEMO_SOURCE = 'demo';

/** The demo seniority of a grade code: L1..L9 as 1..9, the top grade 0. */
function level(code: string): number {
  const m = /^L(\d+)$/.exec(code);
  return m ? Number(m[1]) : 0;
}

type Tier = 'senior' | 'mid' | 'junior';
const tierOf = (n: number): Tier => (n <= 3 ? 'senior' : n <= 6 ? 'mid' : 'junior');

/** Classes of each mode a tier may use without an exception. */
const ALLOWED: Record<Tier, Record<string, readonly string[]>> = {
  senior: {
    air: ['economy', 'premium_economy'],
    train: ['sleeper', 'ac_3', 'ac_2'],
    bus: ['seater', 'ac_sleeper'],
    taxi: ['hatchback', 'sedan'],
    own_vehicle: ['two_wheeler', 'car'],
  },
  mid: {
    air: ['economy'],
    train: ['sleeper', 'ac_3'],
    bus: ['seater', 'ac_sleeper'],
    taxi: ['hatchback'],
    own_vehicle: ['two_wheeler'],
  },
  junior: {
    air: [],
    train: ['sleeper'],
    bus: ['seater'],
    taxi: [],
    own_vehicle: ['two_wheeler'],
  },
};

/** Whole rupees for cities of class A, B, C. */
const HOTEL: Record<Tier, readonly [number, number, number]> = {
  senior: [6000, 4500, 3000],
  mid: [4000, 3000, 2000],
  junior: [2500, 2000, 1500],
};
const ALLOWANCE: Record<Tier, readonly [number, number, number]> = {
  senior: [1500, 1200, 1000],
  mid: [1000, 800, 600],
  junior: [600, 500, 400],
};

export const DEMO_CITIES: readonly (readonly [string, 'A' | 'B'])[] = [
  ['mumbai', 'A'],
  ['delhi', 'A'],
  ['bengaluru', 'A'],
  ['chennai', 'A'],
  ['kolkata', 'A'],
  ['hyderabad', 'A'],
  ['pune', 'B'],
  ['ahmedabad', 'B'],
  ['jaipur', 'B'],
  ['lucknow', 'B'],
  ['nagpur', 'B'],
  ['indore', 'B'],
];

const paise = (rupees: number) => String(BigInt(rupees) * 100n);
const CLASSES = ['A', 'B', 'C'] as const;

export function demoPolicyVersion(gradeCodes: readonly string[]): RuleVersion {
  const grades = gradeCodes.map((code) => ({ code, tier: tierOf(level(code)) }));
  const perClass = (table: Record<Tier, readonly [number, number, number]>) => ({
    kind: 'lookup',
    dimensions: [GRADE_DIMENSION, CITY_CLASS_DIMENSION],
    result: 'money',
    rows: grades.flatMap(({ code, tier }) =>
      CLASSES.map((c, i) => ({ keys: [code, c], value: paise(table[tier][i]!) })),
    ),
    default: '0',
  });
  return {
    id: `${POLICY_PACK}:demo:1`,
    packKey: POLICY_PACK,
    effectiveFrom: DEMO_EFFECTIVE_FROM,
    scope: { country: COUNTRY },
    status: 'approved',
    verified: false,
    source: DEMO_SOURCE,
    changeNote: 'Invented demo values.',
    values: {
      class_allowed: {
        kind: 'lookup',
        dimensions: [GRADE_DIMENSION, MODE_DIMENSION, CLASS_DIMENSION],
        result: 'boolean',
        rows: grades.flatMap(({ code, tier }) =>
          MODES.flatMap((mode) =>
            TRAVEL_MODES[mode].map((travelClass) => ({
              keys: [code, mode, travelClass],
              value: String((ALLOWED[tier][mode] ?? []).includes(travelClass)),
            })),
          ),
        ),
        default: 'false',
      },
      hotel_cap_per_night: perClass(HOTEL),
      daily_allowance: perClass(ALLOWANCE),
      city_class: {
        kind: 'lookup',
        dimensions: [CITY_DIMENSION],
        result: 'text',
        rows: DEMO_CITIES.map(([city, cityClass]) => ({ keys: [city], value: cityClass })),
        default: 'C',
      },
      advance_max_percent: { kind: 'count', value: '80' },
      advance_stale_days: { kind: 'count', value: '30' },
      actuals_tolerance_percent: { kind: 'count', value: '10' },
      fare_categories: { kind: 'text', value: 'FARE' },
      stay_categories: { kind: 'text', value: 'LODGING' },
    },
  } as RuleVersion;
}
