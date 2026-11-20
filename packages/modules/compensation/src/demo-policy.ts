import type { RuleVersion } from '@solarhr/rules';
import { COUNTRY, GRADE_ALLOWANCES_PACK, GRADE_POLICY_PACK, SALARY_BAND_PACK } from './packs';

/*
 * INVENTED demo policy for the demo organisation: bands, allowances, notice, probation, limits and
 * travel class per grade. These numbers belong to no real company; they exist so every screen has
 * data. The real values are entered by the company in the rules studio (they arrive here as
 * approved, unverified versions with source "demo", and are replaced by new versions, never edited).
 */

export const DEMO_EFFECTIVE_FROM = '2026-04-01';
export const DEMO_SOURCE = 'demo';
const rupees = (n: number) => String(BigInt(Math.round(n)) * 100n);
const money = (n: number) => rupees(n);

/** The demo seniority level of a grade code: L1..L9 as 1..9, the top grade above them. */
function level(code: string, index: number): number {
  const m = /^L(\d+)$/.exec(code);
  return m ? Number(m[1]) : 10 + index;
}

export const DEMO_CITY_TIERS = ['tier1', 'tier2', 'tier3'] as const;

export function demoPolicyVersions(gradeCodes: readonly string[]): RuleVersion[] {
  const levels = gradeCodes.map((code, i) => ({ code, n: level(code, i) }));
  const base = {
    effectiveFrom: DEMO_EFFECTIVE_FROM,
    scope: { country: COUNTRY },
    status: 'approved' as const,
    verified: false,
    source: DEMO_SOURCE,
    changeNote: 'Invented demo values.',
  };
  const byGrade = (f: (n: number) => string) =>
    levels.map(({ code, n }) => ({ keys: [code], value: f(n) }));
  return [
    {
      ...base,
      id: 'salary_band:demo:1',
      packKey: SALARY_BAND_PACK,
      values: {
        band_min: {
          kind: 'lookup',
          dimensions: ['grade'],
          result: 'money',
          rows: byGrade((n) => money(250_000 + n * 200_000)),
        },
        band_max: {
          kind: 'lookup',
          dimensions: ['grade'],
          result: 'money',
          rows: byGrade((n) => money((250_000 + n * 200_000) * 1.5)),
        },
      },
    },
    {
      ...base,
      id: 'grade_allowances:demo:1',
      packKey: GRADE_ALLOWANCES_PACK,
      values: {
        hra: {
          kind: 'lookup',
          dimensions: ['grade'],
          result: 'money',
          rows: byGrade((n) => money(1500 + n * 1200)),
        },
        conveyance: {
          kind: 'lookup',
          dimensions: ['grade'],
          result: 'money',
          rows: byGrade((n) => money(1600 + n * 400)),
        },
        site: {
          kind: 'lookup',
          dimensions: ['grade'],
          result: 'money',
          rows: byGrade((n) => money(1000 + n * 500)),
        },
        mobile: {
          kind: 'lookup',
          dimensions: ['grade'],
          result: 'money',
          rows: byGrade((n) => money(300 + n * 150)),
        },
        food: {
          kind: 'lookup',
          dimensions: ['grade'],
          result: 'money',
          rows: byGrade((n) => money(1000 + n * 100)),
        },
        vehicle: {
          kind: 'lookup',
          dimensions: ['grade'],
          result: 'money',
          rows: byGrade((n) => money(n >= 6 ? 6000 + (n - 6) * 2500 : 0)),
        },
        daily: {
          kind: 'lookup',
          dimensions: ['grade', 'city_tier'],
          result: 'money',
          rows: levels.flatMap(({ code, n }) =>
            DEMO_CITY_TIERS.map((tier, t) => ({
              keys: [code, tier],
              value: money(400 + n * 100 - t * 100),
            })),
          ),
        },
      },
    },
    {
      ...base,
      id: 'grade_policy:demo:1',
      packKey: GRADE_POLICY_PACK,
      values: {
        notice_days: {
          kind: 'lookup',
          dimensions: ['grade'],
          result: 'count',
          rows: byGrade((n) => String(n >= 7 ? 90 : n >= 4 ? 60 : 30)),
        },
        probation_months: {
          kind: 'lookup',
          dimensions: ['grade'],
          result: 'count',
          rows: byGrade((n) => String(n >= 7 ? 6 : 3)),
        },
        approval_limit: {
          kind: 'lookup',
          dimensions: ['grade'],
          result: 'money',
          rows: byGrade((n) => money(n * n * 5000)),
        },
        travel_class: {
          kind: 'lookup',
          dimensions: ['grade'],
          result: 'text',
          rows: byGrade((n) => (n >= 7 ? 'Business' : n >= 4 ? 'Economy plus' : 'Economy')),
        },
      },
    },
  ];
}
