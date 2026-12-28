/*
 * The wording of one offer's letter (pure: no database, no clock). HR never edits markup: the
 * standard letter's body is read as a list of blocks, the plain paragraphs are editable as text
 * (`**bold**`, a new line, `{{field}}` for a merge field) and everything else (the table of pay and
 * dates, the signature, the annexure) is fixed. The body is put back together here and then passes
 * the template service's own checks, so a required field cannot be dropped and no markup can be
 * typed in.
 */

export interface TextBlock {
  kind: 'text';
  text: string;
  /** The subject line keeps its style. */
  subject?: boolean | undefined;
}

/** A part of the letter HR cannot change, named by its place among the fixed parts. */
export interface FixedRef {
  kind: 'fixed';
  ref: number;
}

export type WordingBlock = TextBlock | FixedRef;

export type FixedPart = 'table' | 'signature' | 'annexure' | 'other';

export interface FixedBlock extends FixedRef {
  part: FixedPart;
  /** What it says, as text, for the editor. */
  preview: string;
  html: string;
}

export type BaseBlock = TextBlock | FixedBlock;

export const WORDING_LIMITS = { blocks: 60, text: 2000 } as const;

const VOID = new Set(['br', 'hr']);
const TAG = /<(\/?)([A-Za-z][A-Za-z0-9]*)([^>]*?)(\/?)>/g;

/** The top-level elements of a validated body, in order. */
function topLevel(html: string): { name: string; attributes: string; html: string }[] {
  const out: { name: string; attributes: string; html: string }[] = [];
  let depth = 0;
  let start = 0;
  let name = '';
  let attributes = '';
  let last = 0;
  const loose = (to: number) => {
    const between = html.slice(last, to).trim();
    if (between) out.push({ name: '', attributes: '', html: between });
  };
  for (const match of html.matchAll(TAG)) {
    const [raw, closing, tag, attrs, selfClosing] = match as unknown as [
      string,
      string,
      string,
      string,
      string,
    ];
    const at = match.index;
    const lone = VOID.has(tag.toLowerCase()) || selfClosing === '/';
    if (depth === 0) {
      loose(at);
      start = at;
      name = tag.toLowerCase();
      attributes = attrs.trim();
      if (lone) {
        out.push({ name, attributes, html: raw });
        last = at + raw.length;
        continue;
      }
      depth = 1;
      continue;
    }
    if (lone) continue;
    depth += closing ? -1 : 1;
    if (depth === 0) {
      last = at + raw.length;
      out.push({ name, attributes, html: html.slice(start, last) });
    }
  }
  loose(html.length);
  return out;
}

const INLINE = /<br\s*\/?>|<\/?(?:strong|b)>/g;

const unescape = (text: string) =>
  text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

const escape = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const plain = (inner: string) =>
  unescape(
    inner
      .replace(/<br\s*\/?>/g, '\n')
      .replace(/<\/?(?:strong|b)>/g, '**')
      .replace(/<[^>]*>/g, ' '),
  );

function textOf(element: { name: string; attributes: string; html: string }): TextBlock | null {
  if (element.name !== 'p') return null;
  if (element.attributes !== '' && element.attributes !== 'class="subject"') return null;
  const inner = element.html.replace(/^<p[^>]*>/, '').replace(/<\/p>$/, '');
  if (inner.replace(INLINE, '').includes('<')) return null;
  const text = plain(inner).trim();
  return { kind: 'text', text, ...(element.attributes ? { subject: true } : {}) };
}

const preview = (html: string) =>
  plain(html.replace(/<\/(p|tr|h[1-6]|li|div)>/g, '\n').replace(/<\/t[dh]>/g, ' '))
    .replace(/\*\*/g, '')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');

/**
 * The standard letter as blocks. Everything from the first page break on (the annexure) is fixed,
 * and so is anything that is not a plain paragraph.
 */
export function splitBody(bodyHtml: string): BaseBlock[] {
  const blocks: BaseBlock[] = [];
  let refs = 0;
  let annexure = false;
  for (const element of topLevel(bodyHtml)) {
    if (element.attributes.includes('page-break')) annexure = true;
    const text = annexure ? null : textOf(element);
    if (text) {
      blocks.push(text);
      continue;
    }
    const part: FixedPart = annexure
      ? 'annexure'
      : element.name === 'table'
        ? 'table'
        : element.attributes.includes('signature-area')
          ? 'signature'
          : 'other';
    blocks.push({
      kind: 'fixed',
      ref: refs++,
      part,
      preview: preview(element.html),
      html: element.html,
    });
  }
  return blocks;
}

function paragraph(block: TextBlock): string {
  const inner = escape(block.text.trim().replace(/\r\n?/g, '\n'))
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
  return `<p${block.subject ? ' class="subject"' : ''}>${inner}</p>`;
}

export type WordingProblem = 'fixed_parts' | 'too_many' | 'too_long' | 'empty';

/**
 * The body from the edited blocks. The fixed parts must all be there, once, in their order; a
 * paragraph may sit anywhere before the annexure.
 */
export function assembleBody(
  base: readonly BaseBlock[],
  blocks: readonly WordingBlock[],
): { html: string } | { problem: WordingProblem } {
  const fixed = base.filter((b): b is FixedBlock => b.kind === 'fixed');
  if (blocks.length > WORDING_LIMITS.blocks) return { problem: 'too_many' };
  const used = blocks.filter((b): b is FixedRef => b.kind === 'fixed').map((b) => b.ref);
  if (used.length !== fixed.length || used.some((ref, i) => ref !== fixed[i]!.ref))
    return { problem: 'fixed_parts' };
  const firstAnnexure = fixed.find((b) => b.part === 'annexure')?.ref;
  let inAnnexure = false;
  const out: string[] = [];
  for (const block of blocks) {
    if (block.kind === 'fixed') {
      if (block.ref === firstAnnexure) inAnnexure = true;
      out.push(fixed.find((b) => b.ref === block.ref)!.html);
      continue;
    }
    if (inAnnexure) return { problem: 'fixed_parts' };
    if (block.text.trim() === '') return { problem: 'empty' };
    if (block.text.length > WORDING_LIMITS.text) return { problem: 'too_long' };
    out.push(paragraph(block));
  }
  return { html: out.join('\n') };
}

/** The paragraphs of a body, as the text HR reads and edits. */
export const paragraphsOf = (bodyHtml: string): string[] =>
  splitBody(bodyHtml).flatMap((b) => (b.kind === 'text' ? [b.text] : []));

/** A fixed part a paragraph sits under; `top` is above the first of them. */
export type Place = FixedPart | 'top';

export type ParagraphChange =
  | { kind: 'same'; text: string }
  | { kind: 'added'; text: string }
  | { kind: 'removed'; text: string }
  | { kind: 'changed'; before: string; text: string }
  /** The same words in another place: what it now follows, and what it followed. */
  | { kind: 'moved'; text: string; from: Place; to: Place };

const FIXED = '\u0000';

/**
 * The reworded letter against the standard one, the fixed parts holding their places: paragraphs
 * added, removed, reworded, and moved (past the table of pay, the signature, or each other).
 */
export function diffLetter(
  before: readonly BaseBlock[],
  after: readonly BaseBlock[],
): ParagraphChange[] {
  const flat = (blocks: readonly BaseBlock[]) => {
    let place: Place = 'top';
    const items: string[] = [];
    const places = new Map<string, Place>();
    for (const block of blocks) {
      if (block.kind === 'fixed') {
        place = block.part;
        items.push(`${FIXED}${block.ref}`);
      } else {
        items.push(block.text);
        places.set(block.text, place);
      }
    }
    return { items, places };
  };
  const a = flat(before);
  const b = flat(after);
  const changes = diffParagraphs(a.items, b.items, (item) => (item.startsWith(FIXED) ? 1000 : 1));
  const removed = new Set(changes.flatMap((c) => (c.kind === 'removed' ? [c.text] : [])));
  const added = new Set(changes.flatMap((c) => (c.kind === 'added' ? [c.text] : [])));
  const moved = new Set([...removed].filter((text) => added.has(text)));
  return changes.flatMap<ParagraphChange>((c) => {
    if (c.text.startsWith(FIXED)) return [];
    if (c.kind === 'removed' && moved.has(c.text)) return [];
    if (c.kind === 'added' && moved.has(c.text))
      return [
        { kind: 'moved', text: c.text, from: a.places.get(c.text)!, to: b.places.get(c.text)! },
      ];
    return [c];
  });
}

/** Paragraph by paragraph: what was kept, added, removed or reworded. */
export function diffParagraphs(
  before: readonly string[],
  after: readonly string[],
  /** How much keeping an item in place is worth: a fixed part is never given up for a paragraph. */
  weight: (item: string) => number = () => 1,
): ParagraphChange[] {
  // Longest common subsequence of whole paragraphs.
  const length = before.map(() => new Array<number>(after.length).fill(0));
  const at = (i: number, j: number) => length[i]?.[j] ?? 0;
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      length[i]![j] =
        before[i] === after[j]
          ? Math.max(at(i + 1, j + 1) + weight(before[i]!), at(i + 1, j), at(i, j + 1))
          : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const out: ParagraphChange[] = [];
  let removed: string[] = [];
  let added: string[] = [];
  const flush = () => {
    // Words that only moved are not paired off as a rewording of something else.
    for (const text of removed.filter((t) => added.includes(t))) {
      out.push({ kind: 'removed', text }, { kind: 'added', text });
      removed.splice(removed.indexOf(text), 1);
      added.splice(added.indexOf(text), 1);
    }
    const pairs = Math.min(removed.length, added.length);
    for (let k = 0; k < pairs; k++)
      out.push({ kind: 'changed', before: removed[k]!, text: added[k]! });
    for (const text of removed.slice(pairs)) out.push({ kind: 'removed', text });
    for (const text of added.slice(pairs)) out.push({ kind: 'added', text });
    removed = [];
    added = [];
  };
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (
      i < before.length &&
      j < after.length &&
      before[i] === after[j] &&
      at(i, j) === at(i + 1, j + 1) + weight(before[i]!)
    ) {
      flush();
      out.push({ kind: 'same', text: after[j]! });
      i++;
      j++;
    } else if (j >= after.length || (i < before.length && at(i + 1, j) >= at(i, j + 1))) {
      removed.push(before[i++]!);
    } else {
      added.push(after[j++]!);
    }
  }
  flush();
  return out;
}
