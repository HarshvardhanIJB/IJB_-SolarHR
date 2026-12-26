/**
 * Typed helpers for writing seeded statutory versions (WP-31). Values are written in rupees as
 * decimal strings and converted to paise exactly (no floats).
 */
import type {
  CalendarValue,
  ComponentDefinition,
  FieldValue,
  Regime,
  RuleVersion,
  Scope,
  SlabRow,
} from '../model';
import { withPrimary } from './primary';
import { CONFIDENCE_LABEL, lowestConfidence, placeName, type FieldProvenance } from './provenance';

/** First day of the seeded history. Values unchanged since before it start here; this is a data
 * baseline for re-running past periods, NOT the legal commencement date of the rule. */
export const BASELINE = '2025-04-01';
/** Labour Codes in force (S.O. 5319(E)–5322(E), 21 Nov 2025). */
export const CODES_IN_FORCE = '2025-11-21';
export const DAY_BEFORE_CODES = '2025-11-20';

/** States seeded by WP-31 (ISO 3166-2:IN subdivision codes). */
export const SEEDED_STATES = ['MH', 'GJ', 'RJ', 'KA', 'TN', 'DL'] as const;
export type SeededState = (typeof SEEDED_STATES)[number];
export const STATE_NAMES: Record<SeededState, string> = {
  MH: 'Maharashtra',
  GJ: 'Gujarat',
  RJ: 'Rajasthan',
  KA: 'Karnataka',
  TN: 'Tamil Nadu',
  DL: 'Delhi',
};

export const IN: Scope = { country: 'IN' };
export const inState = (state: string): Scope => ({ country: 'IN', state });

/** Exact rupee decimal string → paise string. `paise('15000')` = "1500000", `paise('0.75')` = "75". */
export function paise(rupees: string): string {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(rupees.replaceAll(',', ''));
  if (!m) throw new Error(`Not a rupee amount: ${rupees}`);
  const [, sign = '', whole = '0', frac = ''] = m;
  const v = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0') || '0');
  return `${sign && v !== 0n ? '-' : ''}${v}`;
}

export const money = (rupees: string): FieldValue => ({ kind: 'money', paise: paise(rupees) });
export const rate = (percent: string): FieldValue => ({ kind: 'rate', percent });
export const count = (value: string): FieldValue => ({ kind: 'count', value });
export const text = (value: string): FieldValue => ({ kind: 'text', value });
export const bool = (value: boolean): FieldValue => ({ kind: 'boolean', value });
export const formula = (source: string): FieldValue => ({ kind: 'formula', source });
export const components = (list: ComponentDefinition[]): FieldValue => ({
  kind: 'components',
  components: list,
});
export const calendar = (entries: CalendarValue['entries']): FieldValue => ({
  kind: 'calendar',
  entries,
});

/** Slab row in rupees: `[upTo or null, value]`, optional month overrides `{2: '300'}`. */
type RupeeRow = readonly [upTo: string | null, value: string, months?: Record<number, string>];

/** Flat money → money slabs, written in rupees. */
export function flatMoneySlabs(rows: readonly RupeeRow[]): FieldValue {
  return {
    kind: 'slabs',
    mode: 'flat',
    basis: 'money',
    result: 'money',
    rows: rows.map(([upTo, value, months]) => slabRow(upTo, paise(value), months, paise)),
  };
}

/** Flat money → rate slabs (value is a percent). */
export function flatRateSlabs(rows: readonly RupeeRow[]): FieldValue {
  return {
    kind: 'slabs',
    mode: 'flat',
    basis: 'money',
    result: 'rate',
    rows: rows.map(([upTo, value, months]) => slabRow(upTo, value, months, (v) => v)),
  };
}

/** Progressive money → rate slabs (tax bands). */
export function progressiveSlabs(rows: readonly RupeeRow[]): FieldValue {
  return {
    kind: 'slabs',
    mode: 'progressive',
    basis: 'money',
    result: 'rate',
    rows: rows.map(([upTo, value]) => slabRow(upTo, value, undefined, (v) => v)),
  };
}

function slabRow(
  upTo: string | null,
  value: string,
  months: Record<number, string> | undefined,
  conv: (v: string) => string,
): SlabRow {
  const row: SlabRow = { upTo: upTo === null ? null : paise(upTo), value };
  if (months) {
    row.monthOverrides = Object.entries(months).map(([m, v]) => ({
      month: Number(m),
      value: conv(v),
    }));
  }
  return row;
}

/** A seeded version and its per-field provenance. */
export interface Seeded {
  readonly version: RuleVersion;
  readonly provenance: Readonly<Record<string, FieldProvenance>>;
}

export interface SeedInput {
  readonly packKey: string;
  readonly scope: Scope;
  readonly regime?: Regime;
  readonly effectiveFrom: string;
  readonly effectiveTo?: string;
  readonly changeNote: string;
  /** Field name → [value, provenance]. */
  readonly fields: Readonly<Record<string, readonly [FieldValue, FieldProvenance]>>;
  /** Overrides the generated id (`<pack>.<scope>[.<regime>].<from>`). */
  readonly id?: string;
}

/** Version id convention: `pf.IN.2026-09-17`, `gratuity.IN.new_code.2025-11-21`. */
export function versionId(
  packKey: string,
  scope: Scope,
  effectiveFrom: string,
  regime?: Regime,
): string {
  const where = [scope.country, scope.state, scope.entity, scope.grade].filter(Boolean).join('-');
  return [packKey, where, regime, effectiveFrom].filter(Boolean).join('.');
}

/**
 * Build an approved, UNVERIFIED version. `source` summarises the weakest confidence and the
 * distinct sources (within the engine's 1000-character limit); per-field detail stays in
 * provenance.
 */
export function seed(input: SeedInput): Seeded {
  const id = input.id ?? versionId(input.packKey, input.scope, input.effectiveFrom, input.regime);
  const values: Record<string, FieldValue> = {};
  const provenance: Record<string, FieldProvenance> = {};
  for (const [name, [value, p]] of Object.entries(input.fields)) {
    values[name] = value;
    provenance[name] = withPrimary(id, name, value, p, {
      place: placeName(input.scope),
      from: input.effectiveFrom,
      ...(input.effectiveTo !== undefined ? { to: input.effectiveTo } : {}),
    });
  }
  const version: RuleVersion = {
    id,
    packKey: input.packKey,
    effectiveFrom: input.effectiveFrom,
    ...(input.effectiveTo !== undefined ? { effectiveTo: input.effectiveTo } : {}),
    scope: input.scope,
    ...(input.regime !== undefined ? { regime: input.regime } : {}),
    status: 'approved',
    verified: false,
    source: sourceSummary(Object.values(provenance)),
    changeNote: input.changeNote,
    values,
  };
  return { version, provenance };
}

export function sourceSummary(list: readonly FieldProvenance[]): string {
  const low = CONFIDENCE_LABEL[lowestConfidence(list)];
  const seen = new Map<string, string>();
  for (const p of list)
    for (const s of p.sources) seen.set(s.id, s.url ? `${s.title} <${s.url}>` : s.title);
  let out = `UNVERIFIED seed (WP-31); weakest value: ${low}. Sources: `;
  const parts = [...seen.values()];
  for (let i = 0; i < parts.length; i++) {
    const next = `${i ? ' | ' : ''}${parts[i]}`;
    if (out.length + next.length > 960) {
      out += ` | +${parts.length - i} more (see provenance)`;
      break;
    }
    out += next;
  }
  return out;
}
