import type { PackDefinition } from '@solarhr/rules';
import {
  CITY_CLASS_DIMENSION,
  CITY_DIMENSION,
  CLASS_DIMENSION,
  GRADE_DIMENSION,
  MODE_DIMENSION,
  POLICY_PACK,
} from './constants';

/*
 * What a grade may choose and receive on a trip, as one rule pack. Lookups are keyed by grade and
 * city class (A, B, C), or grade, mode and class; a `default` answers for any key without its own
 * row. The class of a city is a lookup too (a city not listed is class C by its default). Nothing of
 * it is a literal in code: invented demo values are seeded by `seed-packs.ts`; the company enters
 * its own in the rules studio. Amounts are rupees in the studio, paise in the engine.
 */

export const travelPolicyPack: PackDefinition = {
  key: POLICY_PACK,
  label: 'Travel entitlements by grade and city class',
  description:
    'Which travel mode and class each grade may use, the most a grade may spend on a hotel night and its daily allowance in a city of each class (A, B, C), which class a city is, how much of the estimate an advance may be, and how old an unsettled advance may get before a new one needs an exception. Which expense categories count as a fare and as a hotel stay.',
  regimeAware: false,
  fields: [
    {
      name: 'class_allowed',
      kind: 'lookup',
      dimensions: [GRADE_DIMENSION, MODE_DIMENSION, CLASS_DIMENSION],
      result: 'boolean',
      label: 'Grade may travel by this mode and class (no = an exception with a reason)',
    },
    {
      name: 'hotel_cap_per_night',
      kind: 'lookup',
      dimensions: [GRADE_DIMENSION, CITY_CLASS_DIMENSION],
      result: 'money',
      label: 'Most for one hotel night in a city of this class (0 = no hotel entitlement)',
    },
    {
      name: 'daily_allowance',
      kind: 'lookup',
      dimensions: [GRADE_DIMENSION, CITY_CLASS_DIMENSION],
      result: 'money',
      label: 'Daily allowance for a day in a city of this class',
    },
    {
      name: 'city_class',
      kind: 'lookup',
      dimensions: [CITY_DIMENSION],
      result: 'text',
      label:
        'Class (A, B or C) of a city, by its lower-case name; any other city takes the default',
    },
    {
      name: 'advance_max_percent',
      kind: 'count',
      label: 'An advance may be at most this percent of the estimate (whole number, up to 100)',
    },
    {
      name: 'advance_stale_days',
      kind: 'count',
      label:
        'An advance unsettled for more than this many days warns its holder, and a new advance needs an exception (0 = never)',
    },
    {
      name: 'actuals_tolerance_percent',
      kind: 'count',
      label:
        'Actuals above the approved estimate by more than this percent go back to the approving manager',
    },
    {
      name: 'fare_categories',
      kind: 'text',
      label: 'Expense category codes that are fares (separated by commas)',
    },
    {
      name: 'stay_categories',
      kind: 'text',
      label: 'Expense category codes that are hotel stays (separated by commas)',
    },
  ],
};

export const TRAVEL_PACKS: readonly PackDefinition[] = [travelPolicyPack];
export const POLICY_FIELDS = travelPolicyPack.fields.map((f) => f.name);
