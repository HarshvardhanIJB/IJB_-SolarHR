/*
 * The sources of a value: what a save, a changed value and an uploaded file may do to them. Pure.
 * A cited source vouches for the figure its text states (`states`), at the address it was read.
 * A draft never becomes "primary confirmed" by itself: only verification by someone else does that.
 */

import { ValidationError } from '@solarhr/core';
import { isBusinessDate, type FieldValue } from '@solarhr/rules';
import { citationFits, statesValue, type FieldProvenance } from '@solarhr/rules/packs';

export type StoredSource = FieldProvenance['sources'][number];

export interface SourceInput {
  id?: string | undefined;
  title: string;
  url?: string | undefined;
  kind?: StoredSource['kind'] | undefined;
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
const KINDS = ['primary', 'official_summary', 'secondary', 'catalogue'] as const;
const CITATION = ['issuer', 'number', 'date', 'section'] as const;
/** What a save may leave out of a source it sends again, and must not blank. */
const KEPT_WHEN_ABSENT = ['url', 'accessed', ...CITATION] as const;

export const CHANGED_REVIEW = 'The value was changed in a draft. Check it against its source.';
export const PREVIOUSLY_CITED = 'Previously cited:';

/** A source that cites a document. */
export const isCited = (s: { issuer?: string; number?: string; section?: string }): boolean =>
  !!(s.issuer || s.number || s.section);

export const isWebUrl = (url: string): boolean => /^https?:\/\/\S+$/i.test(url);

/** A source somebody on this site typed, at verification or on a draft. */
export const isPersonSource = (s: { id: string }): boolean =>
  s.id === 'reviewer' || s.id.startsWith('entered_');

/** Whether what is sent is the stored citation, word for word (a part left out is not a change). */
const sameCitation = (sent: SourceInput, stored: StoredSource): boolean =>
  sent.title.slice(0, 300) === stored.title &&
  KEPT_WHEN_ABSENT.every((key) => !sent[key] || sent[key] === stored[key]);

/**
 * The sources to store: those sent, each keeping the details already stored for the same source.
 * A citation is its title, link, date read and reference together: change any of them and what is
 * sent is a new source with no citation. A stored cited source the save does not send stays while
 * it still speaks for the value (`keep`).
 */
export function mergeSources(
  stored: readonly StoredSource[],
  sent: readonly SourceInput[],
  keep: (cited: StoredSource) => boolean,
): StoredSource[] {
  const matched = new Set<StoredSource>();
  const next = sent.map((src, i) => {
    // Sources with links are the same only at the same link; without one, by id or title.
    const sameName = (s: StoredSource) => (!!src.id && s.id === src.id) || s.title === src.title;
    const free = stored.filter(
      (s) => !matched.has(s) && (src.url && s.url ? s.url === src.url : sameName(s)),
    );
    const exact = free.find((s) => isCited(s) && sameCitation(src, s));
    const old = exact ?? free.find((s) => !isCited(s));
    if (old) matched.add(old);
    const altered =
      !exact && stored.some((s) => isCited(s) && (sameName(s) || (!!src.url && s.url === src.url)));
    // A source stored without a citation does not gain one by being sent again with one.
    const uncited = altered || (!!old && !isCited(old));
    const merged: Record<string, unknown> = {
      id: (altered ? old?.id : (src.id ?? old?.id)) ?? `entered_${i + 1}`,
      title: src.title.slice(0, 300),
      // A stored source stays the kind it was: the screen sends every typed source as secondary.
      kind: old ? old.kind : altered ? 'secondary' : (src.kind ?? 'secondary'),
    };
    for (const key of KEPT_WHEN_ABSENT) {
      const sent = uncited && key !== 'url' && key !== 'accessed' ? undefined : src[key];
      const value = sent || old?.[key];
      if (value) merged[key] = key === 'url' ? value.slice(0, 500) : value;
    }
    for (const key of ['states', 'says', 'applies'] as const)
      if (old?.[key] !== undefined) merged[key] = old[key];
    return merged as unknown as StoredSource;
  });
  next.push(...stored.filter((s) => isCited(s) && !matched.has(s) && keep(s)));
  if (next.length > MAX_SOURCES) throw new ValidationError('errors.rules.tooManySources');
  return next;
}

/**
 * The confidence a draft may hold after somebody asks for one. A changed value stays where the
 * change put it (assumed), and nothing typed or uploaded raises a field to confirmed.
 */
export function draftConfidence(
  asked: FieldProvenance['confidence'] | undefined,
  current: FieldProvenance['confidence'],
  unchanged: boolean,
): FieldProvenance['confidence'] {
  if (!asked || !unchanged) return current;
  return asked === 'primary_confirmed' ? current : asked;
}

/**
 * The confidence the sources support with no verification behind them: confirmed only by a
 * shipped or cited official text that states the value, for this place and these dates.
 */
export function supportedConfidence(
  sources: readonly StoredSource[],
  value: FieldValue,
  version: Parameters<typeof citationFits>[1],
): FieldProvenance['confidence'] {
  const official = sources.some(
    (s) =>
      !isPersonSource(s) &&
      (s.kind === 'primary' || s.kind === 'official_summary') &&
      statesValue(s.states, value) &&
      citationFits(s.applies, version),
  );
  if (official) return 'primary_confirmed';
  return sources.some((s) => s.url) ? 'secondary_only' : 'assumed';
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
    .map((s) => {
      const ref = [s.issuer, s.number, s.date, s.section].filter(Boolean).join(', ');
      // A citation read against the old value is recorded with what it said of it.
      return s.says
        ? `${ref}, which said of the old value: ${s.says.replace(/\.$/, '')}`
        : `${ref}, for the old value`;
    })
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
 * The confidence is always assumed. A citation whose text states the new figure stays, for the
 * verifier to see; any other comes off and the note says what it was. Changed back to the base
 * figure, the base's sources, review and note return.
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
      confidence: 'assumed',
      review: base.review,
      note: base.note,
    };
  }
  const stating: StoredSource[] = [];
  for (const s of [...current.sources, ...(base?.sources ?? [])])
    if (statesValue(s.states, value) && !stating.some((x) => sameSource(x, s))) stating.push(s);
  const uncited = current.sources.filter((s) => !isCited(s));
  const dropped = current.sources.filter((s) => isCited(s) && !statesValue(s.states, value));
  // A note nobody touched in this draft was written about the old figure.
  const own = base && current.note === base.note ? null : current.note;
  const note = withRecord(own?.split(PREVIOUSLY_CITED)[0]?.trim() || null, current.note, dropped);
  // What supported the old figure does not go on beside a citation for the new one.
  const others = stating.length > 0 ? uncited.filter(isPersonSource) : uncited;
  return {
    sources: [...stating, ...others].slice(0, MAX_SOURCES),
    confidence: 'assumed',
    review:
      stating.length > 0
        ? `A cited text states this figure: ${stating
            .map((s) => [s.number, s.section].filter(Boolean).join(', '))
            .join('; ')}. Check that it applies here and for these dates, then verify.`.slice(
            0,
            1000,
          )
        : CHANGED_REVIEW,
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
      kind: KINDS.find((kind) => kind === s.kind) ?? 'secondary',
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
