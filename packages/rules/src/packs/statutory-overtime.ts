/**
 * `statutory_overtime` — the hours, the multiple and the rounding the OSH Code and its Central Rules
 * give for overtime, and the rest days a week allows. A pack of its own: a site that already holds
 * `worker_protection` receives these as a new pack, since a stored pack is never changed. They give
 * the comparison HR sees; what they do to pay is the company's choice.
 */
import type { PackDefinition } from '../model';
import { prov } from './provenance';
import { CODES_IN_FORCE, IN, count, seed, type Seeded } from './seed';

export const statutoryOvertimePack: PackDefinition = {
  key: 'statutory_overtime',
  label: 'Statutory overtime figures',
  regimeAware: false,
  fields: [
    { name: 'daily_hours', kind: 'count', label: 'Hours of work in a day' },
    { name: 'weekly_hours', kind: 'count', label: 'Hours of work in a week before overtime' },
    { name: 'weekly_max_days', kind: 'count', label: 'Most days of work in one week' },
    {
      name: 'week_first_weekday',
      kind: 'count',
      label: 'Day the week begins (0 is Sunday: midnight on Saturday)',
    },
    { name: 'overtime_multiple', kind: 'count', label: 'Overtime pay as a multiple of wages' },
    { name: 'wage_day_divisor', kind: 'count', label: 'Days a month’s wages are divided over' },
    { name: 'overtime_quarter_limit_hours', kind: 'count', label: 'Overtime hours in a quarter' },
    {
      name: 'rounding_half_from_minutes',
      kind: 'count',
      label: 'A fraction of an hour from this many minutes counts as half an hour',
    },
    {
      name: 'rounding_hour_above_minutes',
      kind: 'count',
      label: 'A fraction of an hour above this many minutes counts as an hour',
    },
    {
      name: 'compensatory_holidays_per_week',
      kind: 'count',
      label: 'Most compensatory holidays given in one week',
    },
  ],
};

const read = (review: string) => prov('assumed', ['codesCommencement'], review);

export const statutoryOvertimeVersions: readonly Seeded[] = [
  seed({
    packKey: 'statutory_overtime',
    scope: IN,
    effectiveFrom: CODES_IN_FORCE,
    changeNote: 'OSH Code, 2020 and Central Rules, 2026: hours, overtime and rest.',
    fields: {
      daily_hours: [count('8'), read('OSH Code s.25(1)(a): eight hours in a day.')],
      weekly_hours: [
        count('48'),
        read('Central Rules r.69(1)(b): confirm the State’s rules say the same.'),
      ],
      weekly_max_days: [count('6'), read('OSH Code s.26(1): not more than six days in a week.')],
      week_first_weekday: [count('0'), read('OSH Code s.2(1)(zzk): from midnight on Saturday.')],
      overtime_multiple: [count('2'), read('OSH Code s.27: twice the rate of wages.')],
      wage_day_divisor: [
        count('26'),
        read('Central Rules r.69(3): the daily wage of a monthly worker is 1/26 of the month’s.'),
      ],
      overtime_quarter_limit_hours: [
        count('144'),
        read('Central Rules r.69(4), proviso: confirm it covers this work and the State’s figure.'),
      ],
      rounding_half_from_minutes: [count('15'), read('Central Rules r.69(2).')],
      rounding_hour_above_minutes: [count('30'), read('Central Rules r.69(2).')],
      compensatory_holidays_per_week: [count('2'), read('Central Rules r.68(1).')],
    },
  }),
];
