/**
 * `worker_protection` — who the hours protections of the OSH Code cover, and what a lost weekly
 * holiday earns. The Code's "worker" leaves out managerial and administrative staff whatever they
 * earn, and supervisors only above a monthly wage (s.2(1)(zzl)); that wage is the field here, and it
 * decides nothing by itself: the class of a person is HR's and legal's finding, the pack only helps
 * them find whom to check.
 */
import type { PackDefinition } from '../model';
import { prov } from './provenance';
import { CODES_IN_FORCE, IN, count, money, seed, type Seeded } from './seed';

export const workerProtectionPack: PackDefinition = {
  key: 'worker_protection',
  label: 'Who the working-hours protections cover',
  regimeAware: false,
  fields: [
    {
      name: 'supervisory_wage_threshold',
      kind: 'money',
      label: 'Monthly wage above which a supervisor is not a “worker”',
    },
    {
      name: 'rest_day_following_months',
      kind: 'count',
      label: 'Months after the month of a lost weekly holiday in which it may still be given',
    },
  ],
};

export const workerProtectionVersions: readonly Seeded[] = [
  seed({
    packKey: 'worker_protection',
    scope: IN,
    effectiveFrom: CODES_IN_FORCE,
    changeNote: 'OSH Code, 2020: the definition of worker and compensatory holidays.',
    fields: {
      supervisory_wage_threshold: [
        money('18000'),
        prov(
          'assumed',
          ['codesCommencement'],
          'OSH Code s.2(1)(zzl): confirm the amount and whether a central notification has changed it.',
        ),
      ],
      rest_day_following_months: [
        count('2'),
        prov(
          'assumed',
          ['codesCommencement'],
          'OSH Code s.26(3): within the month the holiday was due or the two months after it.',
        ),
      ],
    },
  }),
];
