import { ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import type { RuleBook } from '@solarhr/rules';

/*
 * What a declaration screen and the checks need from the income_tax pack on a date: the tax year,
 * the heads and their sections, which regime allows them, the limits to show, the rent cities and the
 * month until which a regime may change. Every value comes from the pack; the names of its fields are
 * the only thing written here.
 */

const PACK = 'income_tax';
const COUNTRY = 'IN';

/** Pack limit fields that describe a head (wiring: names, not values). */
const LIMITS: Record<string, readonly string[]> = {
  investments: ['combined_investment_limit'],
  pension_fund: ['combined_investment_limit'],
  nps_employee: ['combined_investment_limit'],
  nps_additional: ['nps_additional_limit'],
  health_self: ['health_insurance_limit', 'health_insurance_senior_limit'],
  health_parents: ['health_insurance_limit', 'health_insurance_senior_limit'],
  deposit_interest: ['deposit_interest_limit', 'deposit_interest_senior_limit'],
};

export interface HeadRule {
  key: string;
  section: string;
  allowedNew: boolean;
  /** Pack limit field name to its value in paise. */
  limits: { field: string; amount: bigint }[];
}

export interface TaxYearRules {
  label: string;
  start: string;
  end: string;
  law: string;
  defaultRegime: 'new' | 'old';
  regimeChangeUntilMonth: number;
  heads: HeadRule[];
  homeLoan: { section: string; limit: bigint; allowedNew: boolean };
  hraSection: string;
  /** Keys of `hra_city_class`; any other city counts as the rest. */
  cities: string[];
  /** Annual rent above which the landlord's PAN is required (null: the pack states none). */
  landlordPanAbove: bigint | null;
}

/** The rule book, read as the system: rules are not personal data. */
export const ruleBook = (s: ScopedSession): Promise<RuleBook> =>
  loadRuleBook(new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher()));

/** The rules of the tax year a date falls in, or null when the pack has no version for it. */
export function taxYearRulesOn(book: RuleBook, date: string): TaxYearRules | null {
  try {
    const r = book.resolve(PACK, { date, scope: { country: COUNTRY } });
    const start = r.date('tax_year_start');
    const end = r.date('tax_year_end');
    // A date outside the year the version states: the pack has no version for that year yet.
    if (date < start || date > end) return null;
    const spec = book.pack(PACK).fields.find((f) => f.name === 'deductions');
    const variables = spec && 'variables' in spec ? (spec.variables ?? []) : [];
    const sections = new Map(
      r.lookup('deduction_sections').rows.map((row) => [row.keys[0] as string, row.value]),
    );
    const newHeads = r.lookup('new_regime_deduction_heads');
    const heads = variables
      .map((v) => v.name)
      .filter((name) => name.startsWith('claim_'))
      .map((name) => name.slice('claim_'.length))
      .map((key) => ({
        key,
        section: sections.get(key) ?? '',
        allowedNew:
          (newHeads.rows.find((row) => row.keys[0] === key)?.value ?? newHeads.default) === 'true',
        limits: (LIMITS[key] ?? []).map((field) => ({ field, amount: r.money(field) })),
      }));
    let landlordPanAbove: bigint | null = null;
    try {
      landlordPanAbove = r.money('hra_landlord_pan_rent_above');
    } catch {
      landlordPanAbove = null;
    }
    return {
      label: r.text('tax_year'),
      start,
      end,
      law: r.text('law'),
      defaultRegime: r.text('default_regime') === 'old' ? 'old' : 'new',
      regimeChangeUntilMonth: Number(r.count('regime_change_until_month').n),
      heads,
      homeLoan: {
        section: r.text('house_property_section'),
        limit: r.money('self_occupied_interest_limit'),
        allowedNew: r.boolean('self_occupied_interest_new_regime'),
      },
      hraSection: r.text('hra_section'),
      cities: r.lookup('hra_city_class').rows.map((row) => row.keys[0] as string),
      landlordPanAbove,
    };
  } catch {
    return null;
  }
}
