/**
 * Citations from government sources: a field is primary confirmed only with a complete one, every
 * finding points at a real seeded field, and nothing is verified.
 */
import { describe, expect, it } from 'vitest';
import { stableStringify } from '../../serialize';
import { hostOf, OFFICIAL_HOSTS, PRIMARY_FINDINGS } from '../primary';
import { STATUTORY_SEEDS, STATUTORY_VERSIONS } from '../index';

const fields = STATUTORY_SEEDS.flatMap((s) =>
  Object.entries(s.provenance).map(([field, p]) => ({ id: s.version.id, field, p })),
);

describe('citations from primary sources', () => {
  it('every primary confirmed field cites issuer, number, section, date, URL and read date', () => {
    const confirmed = fields.filter((f) => f.p.confidence === 'primary_confirmed');
    expect(confirmed.length).toBeGreaterThan(0);
    for (const { id, field, p } of confirmed) {
      const at = `${id}.${field}`;
      const complete = p.sources.filter(
        (s) =>
          s.kind === 'primary' &&
          !!s.issuer &&
          !!s.title &&
          !!s.number &&
          !!s.section &&
          /^\d{4}-\d{2}-\d{2}$/.test(s.date ?? '') &&
          /^https:\/\//.test(s.url ?? '') &&
          /^\d{4}-\d{2}-\d{2}$/.test(s.accessed ?? ''),
      );
      expect(complete.length, at).toBeGreaterThan(0);
    }
  });

  it('confirms a field only on an official host', () => {
    for (const { id, field, p } of fields) {
      if (p.confidence !== 'primary_confirmed') continue;
      for (const s of p.sources)
        expect(Object.keys(OFFICIAL_HOSTS), `${id}.${field} ${s.url}`).toContain(hostOf(s.url!));
    }
  });

  it('a confirmed field says what was read, and never that it was not', () => {
    for (const { id, field, p } of fields) {
      if (p.confidence !== 'primary_confirmed') continue;
      const at = `${id}.${field}`;
      expect(p.review, at).toMatch(/^Read in /);
      expect(`${p.review} ${p.note ?? ''}`, at).not.toMatch(
        /could not|not be (read|opened|text)|central sphere|to confirm:/i,
      );
    }
  });

  it('does not confirm from a text that does not govern a private establishment', () => {
    // Central notifications and Central Rules under the new codes; the old Acts govern.
    const central: Readonly<Record<string, string[]>> = {
      'bonus.IN.new_code.2025-11-21': ['eligibility_wage_ceiling', 'calculation_ceiling'],
      'gratuity.IN.new_code.2025-11-21': ['fixed_term_pro_rata'],
      'working_hours.IN.new_code.2025-11-21': ['weekly_hours', 'overtime_day_divisor'],
    };
    const open = fields.filter((f) => central[f.id]?.includes(f.field));
    expect(open).toHaveLength(5);
    for (const { id, field, p } of open)
      expect(p.confidence, `${id}.${field}`).not.toBe('primary_confirmed');
  });

  it('records the value each citation states: the seeded one where confirmed', () => {
    for (const seed of STATUTORY_SEEDS)
      for (const [field, p] of Object.entries(seed.provenance))
        if (p.confidence === 'primary_confirmed')
          for (const s of p.sources)
            expect(s.states, `${seed.version.id}.${field}`).toBe(
              stableStringify(seed.version.values[field]),
            );
    const ka = STATUTORY_SEEDS.find(
      (s) => s.version.id.startsWith('working_hours.IN-KA') && s.provenance.overtime_limit_hours,
    )!;
    const law = ka.provenance.overtime_limit_hours!.sources.find((s) => s.states)!;
    expect(law.states).toBe(stableStringify({ kind: 'count', value: '50' }));
  });

  it('a difference gives the seeded value beside the law', () => {
    for (const { id, field, p } of fields)
      if (p.note?.startsWith('DIFFERS:'))
        expect(p.note, `${id}.${field}`).toMatch(/^DIFFERS: seeded [^;]+; /);
  });

  it('every finding names seeded versions and fields, and no field has two findings', () => {
    const known = new Set(fields.map((f) => `${f.id}|${f.field}`));
    const seen = new Set<string>();
    for (const finding of PRIMARY_FINDINGS) {
      for (const id of finding.ids) {
        for (const field of finding.fields) {
          const key = `${id}|${field}`;
          expect(known.has(key), key).toBe(true);
          expect(seen.has(key), `${key} twice`).toBe(false);
          seen.add(key);
        }
      }
      if (finding.status !== 'confirmed') expect(finding.note?.length).toBeGreaterThan(5);
    }
  });

  it('a field whose primary text differs is not marked confirmed', () => {
    for (const { id, field, p } of fields)
      if (p.note?.startsWith('DIFFERS:'))
        expect(p.confidence, `${id}.${field}`).not.toBe('primary_confirmed');
  });

  it('no field with an open or differing finding is marked confirmed', () => {
    const open = new Set(
      PRIMARY_FINDINGS.filter((f) => f.status !== 'confirmed').flatMap((f) =>
        f.ids.flatMap((id) => f.fields.map((field) => `${id}|${field}`)),
      ),
    );
    for (const { id, field, p } of fields)
      if (open.has(`${id}|${field}`))
        expect(p.confidence, `${id}.${field}`).not.toBe('primary_confirmed');
  });

  // The rules screen's input limits: provenance copied into a draft must still save.
  it('sources stay within what the rules screen accepts', () => {
    for (const { id, field, p } of fields) {
      const at = `${id}.${field}`;
      expect(p.sources.length, at).toBeLessThanOrEqual(10);
      expect(p.note?.length ?? 0, at).toBeLessThanOrEqual(1000);
      for (const s of p.sources) {
        expect(s.id.length, at).toBeLessThanOrEqual(64);
        expect(s.title.length, at).toBeLessThanOrEqual(300);
        expect(s.url?.length ?? 0, at).toBeLessThanOrEqual(500);
      }
    }
  });

  it('nothing is verified by a citation', () => {
    for (const v of STATUTORY_VERSIONS) expect(v.verified, v.id).toBe(false);
  });
});
