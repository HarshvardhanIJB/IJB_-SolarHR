import type { RuleVersion } from '@solarhr/rules';
import { COUNTRY, OVERTIME_PACK } from './constants';

/*
 * INVENTED demo policy for the demo organisation: these numbers belong to no real company; they
 * exist so every screen has data. The company enters its own in the rules studio. Demo versions
 * are seeded approved, unverified, with source "demo", and are replaced by new versions, never edited.
 */

export const DEMO_EFFECTIVE_FROM = '2026-04-01';
export const DEMO_SOURCE = 'demo';

/** The demo seniority of a grade code: L1..L9 as 1..9, the top grade 0. */
function level(code: string): number {
  const m = /^L(\d+)$/.exec(code);
  return m ? Number(m[1]) : 0;
}

type Row = { keys: string[]; value: string };

export function demoOvertimeVersion(gradeCodes: readonly string[]): RuleVersion {
  const grades = gradeCodes.map((code) => ({ code, n: level(code) }));
  const table = (
    result: 'count' | 'boolean' | 'text',
    f: (n: number) => string,
    defaultValue: string,
  ) => ({
    kind: 'lookup' as const,
    dimensions: ['grade'],
    result,
    rows: grades.map(({ code, n }): Row => ({ keys: [code], value: f(n) })),
    default: defaultValue,
  });
  return {
    id: `${OVERTIME_PACK}:demo:1`,
    packKey: OVERTIME_PACK,
    effectiveFrom: DEMO_EFFECTIVE_FROM,
    scope: { country: COUNTRY },
    status: 'approved',
    verified: false,
    source: DEMO_SOURCE,
    changeNote: 'Invented demo values.',
    values: {
      eligible: table('boolean', (n) => String(n >= 6), 'false'),
      min_minutes: table('count', () => '30', '30'),
      rounding_minutes: table('count', () => '15', '15'),
      rounding_mode: table('text', () => 'down', 'down'),
      needs_approval: table('boolean', () => 'true', 'true'),
      year_start_month: { kind: 'count', value: '4' },
    },
  } as RuleVersion;
}
