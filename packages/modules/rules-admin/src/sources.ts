/*
 * The sources of a value: what a save, a changed value and an uploaded file may do to them. Pure.
 * A cited source vouches for the figure its text states (`states`), at the address it was read.
 */

import { ValidationError } from '@solarhr/core';
import { isBusinessDate, stableStringify, type FieldValue } from '@solarhr/rules';
import type { FieldProvenance } from '@solarhr/rules/packs';

export type StoredSource = FieldProvenance['sources'][number];

export interface SourceInput {
  id?: string | undefined;
  title: string;
  url?: string | undefined;
  kind?: 'primary' | 'secondary' | 'catalogue' | undefined;
  accessed?: string | undefined;
  issuer?: string | undefined;
  number?: string | undefined;
  date?: string | undefined;
  section?: string | undefined;
}

/** The parts of a stored provenance row that depend on the value. */
export interface ValueProvenance {
  sources: readonly StoredSource[];
  confidence: FieldProvenance['confidence'];
  review: string;
  note: string | null;
}

const MAX_SOURCES = 10;
const CITATION = ['issuer', 'number', 'date', 'section'] as const;
/** What a save may leave out of a source it sends again, and must not blank. */
const KEPT_WHEN_ABSENT = ['url', 'accessed', ...CITATION] as const;

export const CHANGED_REVIEW = 'The value was changed in a draft. Check it against its source.';
export const PREVIOUSLY_CITED = 'Previously cited for the old value:';

/** A source that cites a document. */
export const isCited = (s: { issuer?: string; number?: string; section?: string }): boolean =>
  !!(s.issuer || s.number || s.section);

export const isWebUrl = (url: string): boolean => /^https?:\/\/\S+$/i.test(url);

/** A source somebody on this site typed, at verification or on a draft. */
export const isPersonSource = (s: { id: string }): boolean =>
  s.id === 'reviewer' || s.id.startsWith('entered_');

/**
 * The sources to store: those sent, each keeping the citation details already stored for the same
 * source. Sources with links are the same only at the same link: a changed link is a new source,
 * with no citation. While the value is still the one the citations were recorded for (`keepCited`),
 * a cited source the save does not mention stays too.
 */
export function mergeSources(
  stored: readonly StoredSource[],
  sent: readonly SourceInput[],
  keepCited: boolean,
): StoredSource[] {
  const matched = new Set<StoredSource>();
  const next = sent.map((src, i) => {
    const sameName = (s: StoredSource) => (!!src.id && s.id === src.id) || s.title === src.title;
    const old = stored.find(
      (s) => !matched.has(s) && (src.url && s.url ? s.url === src.url : sameName(s)),
    );
    if (old) matched.add(old);
    const repointed = !old && !!src.url && stored.some((s) => sameName(s) && !!s.url);
    const merged: Record<string, string> = {
      id: (repointed ? undefined : (src.id ?? old?.id)) ?? `entered_${i + 1}`,
      title: src.title.slice(0, 300),
      // A cited source stays what it was: the screen sends every typed source as secondary.
      kind: repointed
        ? 'secondary'
        : old && isCited(old)
          ? old.kind
          : (src.kind ?? old?.kind ?? 'secondary'),
    };
    for (const key of KEPT_WHEN_ABSENT) {
      if (repointed && key !== 'url' && key !== 'accessed') continue;
      const value = src[key] || old?.[key];
      if (value) merged[key] = key === 'url' ? value.slice(0, 500) : value;
    }
    // The figure a document states belongs to the document and place it was read at.
    if (old?.states && CITATION.every((key) => !src[key] || src[key] === old[key]))
      merged.states = old.states;
    return merged as unknown as StoredSource;
  });
  if (keepCited) next.push(...stored.filter((s) => isCited(s) && !matched.has(s)));
  if (next.length > MAX_SOURCES) throw new ValidationError('errors.rules.tooManySources');
  return next;
}

/** The record of earlier citations inside a note, without its heading. */
function recordIn(note: string | null): string {
  const at = note?.indexOf(PREVIOUSLY_CITED) ?? -1;
  return at < 0 ? '' : note!.slice(at + PREVIOUSLY_CITED.length).trim();
}

/** A new note with the record of earlier citations kept after it. */
export function noteBesideRecord(note: string | null, current: string | null): string | null {
  const older = recordIn(current);
  const record = older ? `${PREVIOUSLY_CITED} ${older}` : '';
  const own = (note ?? '').split(PREVIOUSLY_CITED)[0]!.trim();
  const room = Math.max(0, 1000 - (record ? record.length + 1 : 0));
  return [own.slice(0, room), record].filter(Boolean).join(' ').slice(0, 1000) || null;
}

function withRecord(
  own: string | null,
  current: string | null,
  cited: readonly StoredSource[],
): string | null {
  const fresh = cited
    .map((s) => [s.issuer, s.number, s.date, s.section].filter(Boolean).join(', '))
    .join('; ');
  const older = recordIn(current);
  const record = fresh
    ? `${PREVIOUSLY_CITED} ${fresh}.${older ? ` Before that: ${older}` : ''}`
    : older && `${PREVIOUSLY_CITED} ${older}`;
  return [own, record].filter(Boolean).join(' ').slice(0, 1000) || null;
}

const sameSource = (a: StoredSource, b: StoredSource) => a.title === b.title && a.url === b.url;

/**
 * What a field's provenance becomes when its value changes in a draft. `base` is the row of the
 * version the draft was made from.
 *
 * Changed back to the base figure, the base's sources, confidence and review return. A figure a
 * cited source states is confirmed by that source, and what supported the old one comes off.
 * Otherwise the value is assumed, cited sources come off and the note says what they were.
 */
export function provenanceAfterChange(
  value: FieldValue,
  valueHash: string,
  current: ValueProvenance,
  base: (ValueProvenance & { valueHash: string | null }) | undefined,
): ValueProvenance {
  if (base && base.valueHash === valueHash) {
    const added = current.sources.filter(
      (s) => isPersonSource(s) && !base.sources.some((b) => sameSource(b, s)),
    );
    return {
      sources: [...base.sources, ...added].slice(0, MAX_SOURCES),
      confidence: base.confidence,
      review: base.review,
      note: base.note,
    };
  }
  const states = stableStringify(value);
  const stating: StoredSource[] = [];
  for (const s of [...current.sources, ...(base?.sources ?? [])])
    if (s.states === states && !stating.some((x) => sameSource(x, s))) stating.push(s);
  const dropped = current.sources.filter((s) => isCited(s) && s.states !== states);
  // A note nobody touched in this draft was written about the old figure.
  const own = base && current.note === base.note ? null : current.note;
  const note = withRecord(own?.split(PREVIOUSLY_CITED)[0]?.trim() || null, current.note, dropped);
  if (stating.length > 0) {
    const typed = current.sources.filter((s) => isPersonSource(s) && !isCited(s));
    const primary = stating.some((s) => s.kind === 'primary');
    return {
      sources: [...stating, ...typed].slice(0, MAX_SOURCES),
      confidence: primary ? 'primary_confirmed' : 'assumed',
      review: `Changed to the figure read in ${stating
        .map((s) => [s.number, s.section].filter(Boolean).join(', '))
        .join('; ')}. Confirm the value against it.`.slice(0, 1000),
      note,
    };
  }
  return {
    sources: current.sources.filter((s) => !isCited(s)),
    confidence: 'assumed',
    review: CHANGED_REVIEW,
    note,
  };
}

/**
 * The sources of an uploaded rules file. A file is not trusted to say what a document states, to
 * link anywhere but the web, or to carry a date that is not one.
 */
export function importedSources(raw: unknown): StoredSource[] {
  if (!Array.isArray(raw)) return [];
  const out: StoredSource[] = [];
  for (const item of raw.slice(0, MAX_SOURCES) as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const text = (key: string, max: number) => {
      const v = s[key];
      return typeof v === 'string' && v ? v.slice(0, max) : undefined;
    };
    const url = text('url', 500);
    const next: Record<string, string | undefined> = {
      id: text('id', 64) ?? `entered_${out.length + 1}`,
      title: text('title', 300) ?? 'Source',
      kind: s.kind === 'primary' || s.kind === 'catalogue' ? s.kind : 'secondary',
      url: url && isWebUrl(url) ? url : undefined,
      accessed: isBusinessDate(s.accessed) ? s.accessed : undefined,
      issuer: text('issuer', 200),
      number: text('number', 120),
      date: isBusinessDate(s.date) ? s.date : undefined,
      section: text('section', 200),
    };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    out.push(next as unknown as StoredSource);
  }
  return out;
}
