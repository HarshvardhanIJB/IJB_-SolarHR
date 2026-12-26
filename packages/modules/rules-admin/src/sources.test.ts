/** What a save, a changed value and an uploaded file may do to a value's sources. */
import { describe, expect, it } from 'vitest';
import { stableStringify, type FieldValue } from '@solarhr/rules';
import {
  CHANGED_REVIEW,
  draftConfidence,
  importedSources,
  mergeSources,
  noteBesideRecord,
  PREVIOUSLY_CITED,
  provenanceAfterChange,
  supportedConfidence,
  type StoredSource,
  type ValueProvenance,
} from './sources';

const count = (value: string): FieldValue => ({ kind: 'count', value });
const hash = (value: FieldValue) => stableStringify(value);

const summary: StoredSource = { id: 'summary', title: 'A summary', kind: 'secondary' };
const act: StoredSource = {
  id: 'act',
  title: 'The Act',
  kind: 'primary',
  url: 'https://egazette.gov.in/act.pdf',
  issuer: 'Legislature',
  number: '8 of 1961',
  date: '1961-01-01',
  section: 's.7',
  accessed: '2026-12-26',
  states: stableStringify(count('50')),
};

/* Seeded 0; the Act says 50. */
const base: ValueProvenance & { valueHash: string } = {
  valueHash: hash(count('0')),
  sources: [act, summary],
  confidence: 'secondary_only',
  review: 'No limit was found.',
  note: 'DIFFERS: seeded 0; at most 50.',
};
const change = (to: string, current: ValueProvenance = base) =>
  provenanceAfterChange(count(to), hash(count(to)), current, base);

describe('a changed value', () => {
  it('keeps the citation that states the new figure, and confirms nothing', () => {
    const next = change('50');
    expect(next.sources).toEqual([act]);
    expect(next.confidence).toBe('assumed');
    expect(next.note).toBeNull();
    expect(next.review).toContain('A cited text states this figure: 8 of 1961, s.7');
  });

  it('loses a citation for another figure, and no longer reviews the old one', () => {
    const next = change('40');
    expect(next.sources).toEqual([summary]);
    expect(next.confidence).toBe('assumed');
    expect(next.review).toBe(CHANGED_REVIEW);
    expect(next.note).toBe(
      `${PREVIOUSLY_CITED} Legislature, 8 of 1961, 1961-01-01, s.7, for the old value.`,
    );
  });

  it('gets its citations back, unconfirmed, when changed back in the same draft', () => {
    const next = change('0', change('40'));
    expect(next).toEqual({
      sources: base.sources,
      confidence: 'assumed',
      review: base.review,
      note: base.note,
    });
  });

  it('finds the citation again after passing through another figure', () => {
    expect(change('50', change('40')).sources).toEqual([act]);
  });

  it('records a citation that argued against the old value in its own words', () => {
    const against: StoredSource = { ...act, says: 'the formula rounds; the Act pays pro rata.' };
    delete (against as { states?: string }).states;
    const next = change('40', { ...base, sources: [against, summary] });
    expect(next.note).toContain(
      's.7, which said of the old value: the formula rounds; the Act pays pro rata.',
    );
    expect(next.note).not.toContain('for the old value.');
  });

  it('cannot be asked to be confirmed, and an unchanged one cannot be raised to it', () => {
    expect(draftConfidence('primary_confirmed', 'assumed', false)).toBe('assumed');
    expect(draftConfidence('secondary_only', 'assumed', false)).toBe('assumed');
    expect(draftConfidence('primary_confirmed', 'secondary_only', true)).toBe('secondary_only');
    expect(draftConfidence('assumed', 'primary_confirmed', true)).toBe('assumed');
    expect(draftConfidence('primary_confirmed', 'primary_confirmed', true)).toBe(
      'primary_confirmed',
    );
  });
});

describe('the record of earlier citations', () => {
  const record = `${PREVIOUSLY_CITED} Legislature, 8 of 1961.`;

  it('survives a second and a third note', () => {
    const once = noteBesideRecord('First note.', record);
    const twice = noteBesideRecord('Second note.', once);
    expect(twice).toBe(`Second note. ${record}`);
    expect(noteBesideRecord(twice, twice)).toBe(`Second note. ${record}`);
    expect(noteBesideRecord(null, twice)).toBe(record);
  });

  it('is kept whole under a long note', () => {
    const next = noteBesideRecord('x'.repeat(1000), record)!;
    expect(next.length).toBeLessThanOrEqual(1000);
    expect(next.endsWith(record)).toBe(true);
  });
});

describe('a save', () => {
  const none = () => false;
  const all = () => true;

  it('keeps the citation for the value beside a blog typed in the same save', () => {
    const next = mergeSources(change('50').sources, [{ title: 'A blog' }], all);
    expect(next.map((s) => s.title)).toEqual(['A blog', 'The Act']);
  });

  it('treats a changed link as a new source with no citation', () => {
    const next = mergeSources(
      [act],
      [
        {
          id: 'act',
          title: 'The Act',
          url: 'https://example.com/copy.pdf',
          issuer: 'Legislature',
          number: '8 of 1961',
          section: 's.7',
          kind: 'primary',
        },
      ],
      none,
    );
    expect(next).toEqual([
      {
        id: 'entered_1',
        title: 'The Act',
        url: 'https://example.com/copy.pdf',
        kind: 'secondary',
      },
    ]);
  });

  it('treats any rewritten part of a citation as a new source, and keeps the stored one', () => {
    for (const rewritten of [
      { section: 's.8' },
      { number: '9 of 1961' },
      { issuer: 'Another body' },
      { date: '1962-01-01' },
      { accessed: '2027-01-01' },
    ]) {
      const next = mergeSources([act], [{ title: 'The Act', url: act.url, ...rewritten }], all);
      expect(next, JSON.stringify(rewritten)).toEqual([
        expect.objectContaining({ id: 'entered_1', kind: 'secondary' }),
        act,
      ]);
      expect(next[0]).not.toHaveProperty('section');
      expect(next[0]).not.toHaveProperty('states');
    }
    expect(mergeSources([act], [{ title: 'The Act', url: act.url }], all)).toEqual([act]);
  });

  it('keeps a rewritten citation uncited however many times it is sent', () => {
    const rewritten = { title: 'The Act', url: act.url, section: 's.8', kind: 'primary' as const };
    const once = mergeSources([act], [rewritten], all);
    expect(mergeSources(once, [rewritten], all)).toEqual(once);
    // Also after the stored citation has gone with the old value.
    expect(mergeSources([once[0]!], [rewritten], all)).toEqual([once[0]]);
    expect(once[0]).toEqual({
      id: 'entered_1',
      title: 'The Act',
      url: act.url,
      kind: 'secondary',
    });
  });

  it('refuses an eleventh source rather than dropping a cited one', () => {
    const sent = Array.from({ length: 10 }, (_, i) => ({ title: `Note ${i}` }));
    expect(() => mergeSources([act], sent, all)).toThrow('errors.rules.tooManySources');
    expect(mergeSources([act], sent.slice(0, 9), all)).toHaveLength(10);
  });
});

describe('an uploaded file', () => {
  it('cannot say what a document states, link off the web or carry a false date', () => {
    expect(
      importedSources([
        { ...act, url: 'javascript:alert(1)', accessed: '2026-99-99', date: 'yesterday' },
        'nonsense',
      ]),
    ).toEqual([
      {
        id: 'act',
        title: 'The Act',
        kind: 'primary',
        issuer: 'Legislature',
        number: '8 of 1961',
        section: 's.7',
      },
    ]);
  });
});

describe('confidence with no verification behind it', () => {
  const shipped: StoredSource = { ...act, applies: { place: 'IN-KA', from: '2025-04-01' } };
  const at = (state: string) => ({
    scope: { country: 'IN', state },
    effectiveFrom: '2026-04-01',
  });

  it('is confirmed only by a citation that states the value, here and on these dates', () => {
    expect(supportedConfidence([shipped], count('50'), at('KA'))).toBe('primary_confirmed');
    expect(supportedConfidence([shipped], count('40'), at('KA'))).toBe('secondary_only');
    expect(supportedConfidence([shipped], count('50'), at('MH'))).toBe('secondary_only');
    const typed: StoredSource = { id: 'reviewer', title: 'What I read', kind: 'primary' };
    expect(supportedConfidence([typed], count('50'), at('KA'))).toBe('assumed');
  });
});
