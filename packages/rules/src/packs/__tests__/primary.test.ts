/**
 * Citations from government sources: a field is primary confirmed only with a complete one, every
 * finding points at a real seeded field, and nothing is verified.
 */
import { describe, expect, it } from 'vitest';
import { stableStringify } from '../../serialize';
import { citationFits, deductionMonths, statesValue } from '../provenance';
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
          (s.kind === 'primary' || s.kind === 'official_summary') &&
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

  it('calls nothing on a private site a primary document', () => {
    for (const { id, field, p } of fields)
      for (const s of p.sources)
        if (s.url && (s.kind === 'primary' || s.kind === 'official_summary'))
          expect(hostOf(s.url), `${id}.${field}`).toMatch(/\.gov\.in$/);
  });

  it('names an official summary as one, on the row', () => {
    const summaryOnly = fields.filter(
      (f) =>
        f.p.confidence === 'primary_confirmed' &&
        f.p.sources.every((s) => s.kind === 'official_summary'),
    );
    expect(summaryOnly.length).toBeGreaterThan(0);
    for (const { id, field, p } of summaryOnly)
      expect(p.review, `${id}.${field}`).toContain('official summary');
    // The pages and releases, never an Act, Rules or gazette.
    for (const { p } of fields)
      for (const s of p.sources)
        if (s.url?.includes('esic.gov.in/contribution') || s.url?.includes('PT_Press_Release'))
          expect(s.kind).toBe('official_summary');
  });

  it('says of every open row whether it is central only or to be confirmed', () => {
    const open = PRIMARY_FINDINGS.filter((f) => f.status === 'unsettled').flatMap((f) =>
      f.ids.flatMap((id) => f.fields.map((field) => `${id}|${field}`)),
    );
    for (const { id, field, p } of fields)
      if (open.includes(`${id}|${field}`))
        expect(p.note, `${id}.${field}`).toMatch(/^(Central sphere only|To confirm): /);
  });

  it('records what a differing text states where it states a figure', () => {
    const stated = (id: string, field: string) => {
      const seed = STATUTORY_SEEDS.find((s) => s.version.id === id)!;
      return seed.provenance[field]!.sources.flatMap((s) => (s.states ? [s] : []));
    };
    const mh = stated('working_hours.IN-MH.old_act.2025-04-01', 'daily_hours');
    expect(mh.map((s) => [s.number, s.states])).toEqual([
      ['Ordinance VIII of 2025', stableStringify({ kind: 'count', value: '10' })],
    ]);
    expect(stated('working_hours.IN.new_code.2025-11-21', 'overtime_limit_hours')[0]!.states).toBe(
      stableStringify({ kind: 'count', value: '144' }),
    );
    const [due] = stated('professional_tax.IN-TN.2025-04-01', 'due');
    expect(due!.states).toBe(deductionMonths([8, 1]));
    const calendar = (months: number[]) => ({
      kind: 'calendar' as const,
      entries: [{ id: 'deduction', label: 'Deduct', months, day: 'last' as const, monthOffset: 0 }],
    });
    expect(statesValue(due!.states, calendar([1, 8]))).toBe(true);
    expect(statesValue(due!.states, calendar([9, 3]))).toBe(false);
  });

  it('records the place and the days each citation was read for', () => {
    for (const { id, field, p } of fields)
      if (p.confidence === 'primary_confirmed')
        for (const s of p.sources) expect(s.applies, `${id}.${field}`).toBeDefined();
    const seed = STATUTORY_SEEDS.find((s) => s.version.id.startsWith('working_hours.IN-MH'))!;
    const ordinance = seed.provenance.daily_hours!.sources.find((s) => s.states)!;
    const version = (state: string, effectiveFrom: string) => ({
      scope: { country: 'IN', state },
      effectiveFrom,
    });
    expect(ordinance.applies).toEqual({ place: 'IN-MH', from: '2025-10-01' });
    expect(citationFits(ordinance.applies, version('MH', '2026-04-01'))).toBe(true);
    // Before the Ordinance, or somewhere else, it does not speak.
    expect(citationFits(ordinance.applies, version('MH', '2025-04-01'))).toBe(false);
    expect(citationFits(ordinance.applies, version('KA', '2026-04-01'))).toBe(false);
  });

  it('keeps what a differing text said beside its citation', () => {
    const seed = STATUTORY_SEEDS.find((s) => s.version.id === 'gratuity.IN.new_code.2025-11-21')!;
    const said = seed.provenance.amount!.sources.find((s) => s.says)!;
    expect(said.says).toContain('deceased');
    expect(said.states).toBeUndefined();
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
