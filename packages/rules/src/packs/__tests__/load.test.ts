/**
 * Every seeded statutory pack loads through the engine's own validation, round-trips through
 * serialise/parse without loss, and carries provenance for every value. Nothing is verified.
 */
import { describe, expect, it } from 'vitest';
import { RuleBook } from '../../book';
import { evaluateSlabs } from '../../tables';
import { rational } from '../../rational';
import { BUNDLE_FORMAT, type SlabsValue } from '../../model';
import {
  parseBundle,
  parsePack,
  parseVersion,
  serializeBundle,
  serializePack,
  serializeVersion,
} from '../../serialize';
import { findOverlaps, regimeSelectorKey } from '../../validate';
import {
  REGIME_AWARE_PACKS,
  SEEDED_STATES,
  STATUTORY_PACKS,
  STATUTORY_PROVENANCE,
  STATUTORY_SEEDS,
  STATUTORY_VERSIONS,
  sourceSummary,
  statutoryBook,
  statutoryBundleJson,
} from '../index';

const PACK_KEYS = [
  'wages_definition',
  'pf',
  'esi',
  'professional_tax',
  'lwf',
  'minimum_wage',
  'working_hours',
  'leave_statutory',
  'holiday_work',
  'bonus',
  'gratuity',
  'income_tax',
  'tds_calendar',
  'statutory_calendar',
  'wage_payment',
  'separation_tax',
  'after_exit_payments',
  'worker_protection',
  'statutory_overtime',
];

describe('statutory packs load through the engine', () => {
  const book = statutoryBook();

  it('defines exactly the nineteen catalogue packs', () => {
    expect(STATUTORY_PACKS.map((p) => p.key)).toEqual(PACK_KEYS);
    expect(
      book
        .packs()
        .map((p) => p.key)
        .sort(),
    ).toEqual([...PACK_KEYS].sort());
  });

  it.each(PACK_KEYS)('%s has at least one seeded version', (key) => {
    expect(book.versions(key).length).toBeGreaterThan(0);
  });

  it('has no overlapping approved versions and unique ids', () => {
    expect(findOverlaps(STATUTORY_VERSIONS)).toEqual([]);
    expect(new Set(STATUTORY_VERSIONS.map((v) => v.id)).size).toBe(STATUTORY_VERSIONS.length);
  });

  it('round-trips the bundle through serialise/parse losslessly', () => {
    const json = statutoryBundleJson();
    const bundle = parseBundle(json);
    expect(bundle.format).toBe(BUNDLE_FORMAT);
    expect(bundle.packs).toHaveLength(19);
    expect(bundle.versions).toHaveLength(STATUTORY_VERSIONS.length);
    const byId = new Map(bundle.versions.map((v) => [v.id, v]));
    for (const v of STATUTORY_VERSIONS) expect(byId.get(v.id)).toEqual(v);
    for (const p of STATUTORY_PACKS) expect(bundle.packs.find((x) => x.key === p.key)).toEqual(p);
    // A book built from the parsed bundle is accepted and serialises to identical text.
    const again = RuleBook.create({ packs: bundle.packs, versions: bundle.versions });
    expect(again.versions().length).toBe(STATUTORY_VERSIONS.length);
    expect(serializeBundle(bundle.packs, bundle.versions)).toBe(json);
    expect(statutoryBundleJson()).toBe(json);
  });

  it('round-trips every pack and version individually', () => {
    for (const p of STATUTORY_PACKS) expect(parsePack(serializePack(p))).toEqual(p);
    for (const v of STATUTORY_VERSIONS) expect(parseVersion(serializeVersion(v))).toEqual(v);
  });
});

describe('every seeded value is sourced and unverified', () => {
  it('versions are approved, unverified, with a source and a change note', () => {
    for (const v of STATUTORY_VERSIONS) {
      expect(v.status, v.id).toBe('approved');
      expect(v.verified, v.id).toBe(false);
      expect(v.source.length, v.id).toBeGreaterThan(0);
      expect(v.source.length, v.id).toBeLessThanOrEqual(1000);
      expect(v.source, v.id).toMatch(/^UNVERIFIED seed/);
      expect(v.changeNote.length, v.id).toBeGreaterThan(10);
    }
  });

  it('every field of every version has provenance with a source, confidence and review text', () => {
    for (const { version, provenance } of STATUTORY_SEEDS) {
      expect(Object.keys(provenance).sort(), version.id).toEqual(
        Object.keys(version.values).sort(),
      );
      for (const [field, p] of Object.entries(provenance)) {
        const at = `${version.id}.${field}`;
        expect(p.sources.length, at).toBeGreaterThan(0);
        expect(['primary_confirmed', 'secondary_only', 'assumed'], at).toContain(p.confidence);
        expect(p.review.length, at).toBeGreaterThan(5);
      }
    }
    expect(Object.keys(STATUTORY_PROVENANCE)).toHaveLength(STATUTORY_VERSIONS.length);
  });

  it('confidence matches the sources: primary needs a read official source; secondary needs a URL', () => {
    for (const { version, provenance } of STATUTORY_SEEDS) {
      for (const [field, p] of Object.entries(provenance)) {
        const at = `${version.id}.${field}`;
        if (p.confidence === 'primary_confirmed')
          expect(
            // An official summary counts, and is labelled as one (primary.test.ts).
            p.sources.some(
              (s) => (s.kind === 'primary' || s.kind === 'official_summary') && s.url && s.accessed,
            ),
            at,
          ).toBe(true);
        if (p.confidence === 'secondary_only')
          expect(
            p.sources.some((s) => s.url),
            at,
          ).toBe(true);
        for (const s of p.sources) {
          if (s.url) {
            expect(s.url, at).toMatch(/^https:\/\//);
            expect(s.accessed, at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          }
        }
      }
    }
  });

  it('source summaries stay within the engine limit even with many sources', () => {
    const many = STATUTORY_SEEDS.flatMap((s) => Object.values(s.provenance));
    expect(sourceSummary(many).length).toBeLessThanOrEqual(1000);
  });
});

describe('regime-aware packs have selectors for the country and every seeded state', () => {
  const book = statutoryBook();
  it.each([...REGIME_AWARE_PACKS])('%s', (key) => {
    expect(book.pack(key).regimeAware).toBe(true);
    const selectors = book.versions(regimeSelectorKey(key));
    for (const state of [undefined, ...SEEDED_STATES]) {
      expect(
        selectors.some((v) => v.scope.state === state),
        `${key} ${state ?? 'IN'}`,
      ).toBe(true);
    }
    // Both regimes are seeded for every regime-aware pack.
    const regimes = new Set(book.versions(key).map((v) => v.regime));
    expect([...regimes].sort()).toEqual(['new_code', 'old_act']);
  });
});

describe('income-tax surcharge floor tables stay aligned with the rate tables', () => {
  const book = statutoryBook();
  it.each(book.versions('income_tax').map((v) => v.id))('%s', (id) => {
    const v = book.version(id);
    for (const regime of ['new', 'old']) {
      const rates = v.values[`${regime}_surcharge_rates`] as SlabsValue;
      const floors = v.values[`${regime}_surcharge_floor`] as SlabsValue;
      expect(floors.rows.map((r) => r.upTo)).toEqual(rates.rows.map((r) => r.upTo));
      // Floor of each band = upper bound of the previous band; first band starts at 0.
      floors.rows.forEach((row, i) => {
        expect(row.value).toBe(i === 0 ? '0' : rates.rows[i - 1]?.upTo);
        // The rate at the floor is the previous band's rate.
        if (i > 0) {
          const atFloor = evaluateSlabs(rates, rational(BigInt(row.value)), 1);
          expect(atFloor).toEqual(
            evaluateSlabs(rates, rational(BigInt(rates.rows[i - 1]?.upTo ?? '0')), 1),
          );
        }
      });
    }
  });
});
