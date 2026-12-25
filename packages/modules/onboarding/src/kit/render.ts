/* eslint-disable solarhr-design/no-raw-design-values -- a printed joining form has no theme: its colours are paper's (ink, grey, hairline), as in core's letter layout and the payslip. */
import { escapeHtml, formatRupees, type LetterEntity } from '@solarhr/core/templates';
import { answerInfo, type AnswerInfo } from './answers';
import {
  PLACEHOLDER,
  parsePlaceholder,
  type AnswerDef,
  type Block,
  type KitChecklistRow,
  type Column,
  type FieldRef,
  type FixedRow,
  type FormDefinition,
  ROW_HEIGHT,
  TYPE_SIZE,
  type KitDefinition,
  type PageLayout,
  type Party,
  type SignatureSlot,
} from './model';

/*
 * A company's kit as HTML for the PDF renderer and for the on-screen preview. Pure string building:
 * everything inserted is escaped, images arrive as data URIs, nothing is fetched. An identity or
 * account number prints in full only where the form says so AND the caller asked for a print that
 * may carry it; every other rendering shows the masked form.
 */

export interface KitRow {
  /** Stable name of the row, for answers asked once per row. */
  key: string;
  fields: Record<string, string | null>;
  /** Values never printed, kept so a signature notices them change (`fields` holds the masked form). */
  sealed?: Record<string, string>;
}

export interface KitData {
  /**
   * Raw values by answer (`person.fullName`, `own.religion`, `own.lastPay#<row>`): dates as
   * yyyy-mm-dd, money as paise, yes/no as `yes`|`no`.
   */
  values: Record<string, string | null>;
  /** Numbers kept sealed: how each is shown masked. The full value is in `values` only when asked for. */
  masked: Record<string, string>;
  rows: Record<string, KitRow[] | undefined>;
}

export const emptyKitData = (): KitData => ({ values: {}, masked: {}, rows: {} });

/** How a signature slot was signed. */
export interface SignatureMark {
  name: string;
  /** The organisation's date. */
  on: string;
  how: 'online' | 'paper';
  reference: string | null;
}

export interface ChecklistState {
  applies: boolean;
  submitted: boolean;
  verified: boolean;
  remarks: string | null;
}

export interface IndexEntry {
  code: string;
  title: string;
  applicability: string;
  applies: 'applies' | 'not' | 'unknown';
  done: boolean;
}

export interface RenderForm {
  form: FormDefinition;
  data: KitData;
  marks: Record<string, SignatureMark | undefined>;
  checklist?: Record<string, ChecklistState | undefined>;
  /** The identity numbers this page prints in full: approved for this form, and asked by this print. */
  inFull?: ReadonlySet<string> | undefined;
  /** The fingerprint of what the page shows, printed with its code and revision. */
  stamp?: string | undefined;
  /**
   * Values the form is approved to print in full are hidden here: the page is a reference copy, so
   * it carries no signature and says so. It is never a masked copy of the signed one.
   */
  referenceOnly?: boolean | undefined;
}

export interface Branding {
  entity: LetterEntity;
  logoDataUri?: string | null;
  letterheadDataUri?: string | null;
}

export interface RenderContext {
  kit: KitDefinition;
  branding: Branding;
  fontCss: string;
}

// ------------------------------------------------------------------------------------ values

const CHOICE_LABELS: Record<string, Record<string, string>> = {
  'person.gender': {
    female: 'Female',
    male: 'Male',
    other: 'Other',
    undisclosed: 'Not stated',
  },
  'person.maritalStatus': {
    single: 'Single',
    married: 'Married',
    divorced: 'Divorced',
    widowed: 'Widowed',
    undisclosed: 'Not stated',
  },
  'person.relativeRelation': { father: 'Father', husband: 'Husband', spouse: 'Spouse' },
  'person.relationWord': { son: 'Son', daughter: 'Daughter', child: 'Child', spouse: 'Spouse' },
  'bank.accountType': { savings: 'Savings', current: 'Current' },
  'job.postingKind': { office: 'Office', site: 'Site' },
};

export function printDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

/** A value as it prints, before escaping. Empty when there is none. */
export function printValue(info: AnswerInfo, raw: string | null | undefined): string {
  if (raw === null || raw === undefined || raw === '') return '';
  switch (info.type) {
    case 'date':
      return printDate(raw);
    case 'money':
      return /^-?\d{1,18}$/.test(raw) ? formatRupees(BigInt(raw)) : raw;
    case 'yesno':
      return raw === 'yes' ? 'Yes' : raw === 'no' ? 'No' : raw;
    case 'choice': {
      const own = info.options.find((o) => o.value === raw);
      return own?.label ?? CHOICE_LABELS[info.ref]?.[raw] ?? raw;
    }
    default:
      return info.secret === 'aadhaar' && /^\d{12}$/.test(raw)
        ? raw.replace(/(\d{4})(?=\d)/g, '$1 ')
        : raw;
  }
}

interface Scope {
  own: readonly AnswerDef[];
  data: KitData;
  inFull: ReadonlySet<string>;
  /** On a signer's own sheet: the answers that signer gave. */
  entered?: ReadonlySet<string> | undefined;
}

const NOTHING: ReadonlySet<string> = new Set();

const infoOf = (scope: Scope, ref: string): AnswerInfo =>
  answerInfo(ref, scope.own) ?? {
    ref,
    label: ref,
    type: 'text',
    by: 'company',
    perRow: false,
    required: false,
    secret: null,
    section: null,
    options: [],
  };

/** The printed text of an answer (with a row's key for a per-row one). Not escaped. */
function textOf(scope: Scope, ref: string, full: boolean, rowKey?: string): string {
  const info = infoOf(scope, ref);
  const key = rowKey !== undefined && info.perRow ? `${ref}#${rowKey}` : ref;
  if (info.secret || scope.data.masked[key] !== undefined) {
    // A signer sees in full what they entered themself on the sheet they sign.
    if (scope.entered?.has(ref)) return printValue(info, scope.data.values[key]);
    const value = full && scope.inFull.has(ref) ? scope.data.values[key] : null;
    return value ? printValue(info, value) : (scope.data.masked[key] ?? '');
  }
  return printValue(info, scope.data.values[key]);
}

const rawOf = (scope: Scope, ref: string, rowKey?: string): string | null => {
  const info = infoOf(scope, ref);
  const key = rowKey !== undefined && info.perRow ? `${ref}#${rowKey}` : ref;
  return scope.data.values[key] ?? null;
};

const multiline = (text: string) => escapeHtml(text).replace(/\r?\n/g, '<br>');
const filled = (text: string) => (text ? multiline(text) : '<span class="blank"></span>');

export const box = (on: boolean) => `<span class="box">${on ? 'X' : '&#160;'}</span>`;

function tickList(
  options: readonly { label: string; values: string[] }[],
  value: string | null,
): string {
  return options
    .map(
      (o) =>
        `<span class="tick">${box(value !== null && o.values.includes(value))} ${escapeHtml(o.label)}</span>`,
    )
    .join(' ');
}

/** Company wording with its blanks filled and its alternatives struck out. */
function prose(scope: Scope, text: string): string {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(PLACEHOLDER)) {
    out += multiline(text.slice(last, match.index));
    last = match.index + match[0].length;
    const parsed = parsePlaceholder(match[1]!);
    if (!parsed) {
      out += escapeHtml(match[0]);
    } else if (parsed.kind === 'blank') {
      const value = textOf(scope, parsed.answer, false);
      out += value
        ? `<span class="filled">${multiline(value)}</span>`
        : '<span class="blank"></span>';
    } else {
      const chosen = rawOf(scope, parsed.answer);
      const known = parsed.options.some((o) => o.value === chosen);
      out += parsed.options
        .map((o) =>
          known && o.value !== chosen
            ? `<s>${escapeHtml(o.label)}</s>`
            : `<span>${escapeHtml(o.label)}</span>`,
        )
        .join(' / ');
    }
  }
  return out + multiline(text.slice(last));
}

// ------------------------------------------------------------------------------------ blocks

function fieldsBlock(scope: Scope, columns: 1 | 2, fields: readonly FieldRef[]): string {
  const rows: string[] = [];
  let pending: { label: string; value: string }[] = [];
  /** A whole row for one field: its value takes what the label leaves. */
  const whole = (label: string, value: string) =>
    rows.push(`<tr>${label}<td colspan="${columns === 2 ? 3 : 1}">${value}</td></tr>`);
  const flush = () => {
    if (pending.length === 1) whole(pending[0]!.label, pending[0]!.value);
    else if (pending.length > 1)
      rows.push(`<tr>${pending.map((p) => `${p.label}<td>${p.value}</td>`).join('')}</tr>`);
    pending = [];
  };
  for (const field of fields) {
    const value = filled(textOf(scope, field.answer, field.full ?? false));
    const label = `<td class="label">${escapeHtml(field.label)}</td>`;
    if (field.wide || columns === 1) {
      flush();
      whole(label, value);
      continue;
    }
    pending.push({ label, value });
    if (pending.length === columns) flush();
  }
  flush();
  // Fixed shares, so a row with one field keeps the same columns as a row with two.
  const widths = columns === 2 ? [18, 32, 18, 32] : [34, 66];
  const cols = widths.map((w) => `<col style="width:${w}%">`).join('');
  return `<table class="fields c${columns}"><colgroup>${cols}</colgroup>${rows.join('')}</table>`;
}

function cellHtml(
  scope: Scope,
  column: Column,
  index: number,
  row: { key: string; source: KitRow | undefined; fixed: FixedRow | undefined },
): string {
  let value: string | null = null;
  let text = '';
  if (column.answer) {
    value = rawOf(scope, column.answer, row.key);
    text = textOf(scope, column.answer, column.full ?? false, row.key);
  } else if (column.field && row.source) {
    value = row.source.fields[column.field] ?? null;
    // A sealed column (the declared amounts) holds its masked form beside the value.
    const open =
      column.full && scope.inFull.has('tax.heads') ? row.source.sealed?.[column.field] : undefined;
    // A line of the record holds its dates as they are stored.
    text = open ?? printDate(value ?? '');
  }
  if (column.options) return `<td>${tickList(column.options, value)}</td>`;
  if (!column.answer && !(column.field && row.source)) {
    const fixed = row.fixed?.cells?.[index];
    if (fixed !== undefined) return `<td>${multiline(fixed)}</td>`;
  }
  return `<td>${multiline(text)}</td>`;
}

function tableBlock(scope: Scope, block: Extract<Block, { kind: 'table' }>): string {
  const source = block.source ? (scope.data.rows[block.source] ?? []) : [];
  const lines: { key: string; source: KitRow | undefined; fixed: FixedRow | undefined }[] = [];
  if (block.rows && block.rows.length > 0) {
    const used = new Set<string>();
    for (const fixed of block.rows) {
      const match = fixed.match
        ? source.find(
            (r) =>
              !used.has(r.key) && fixed.match!.values.includes(r.fields[fixed.match!.field] ?? ''),
          )
        : undefined;
      if (match) used.add(match.key);
      lines.push({ key: fixed.key, source: match, fixed });
    }
  } else {
    for (const row of source) lines.push({ key: row.key, source: row, fixed: undefined });
    for (let i = lines.length; i < (block.minRows ?? 1); i += 1) {
      lines.push({ key: `blank${i}`, source: undefined, fixed: undefined });
    }
  }
  const total =
    block.columns.reduce((sum, c) => sum + (c.width ?? 2), 0) + (block.numbered ? 1 : 0);
  const col = (width: number) => `<col style="width:${((width / total) * 100).toFixed(2)}%">`;
  const cols = `${block.numbered ? col(1) : ''}${block.columns.map((c) => col(c.width ?? 2)).join('')}`;
  const head = `${block.numbered ? '<th>#</th>' : ''}${block.columns
    .map((c) => `<th>${escapeHtml(c.label)}</th>`)
    .join('')}`;
  const body = lines
    .map(
      (line, n) =>
        `<tr>${block.numbered ? `<td>${n + 1}</td>` : ''}${block.columns
          .map((c, i) => cellHtml(scope, c, i, line))
          .join('')}</tr>`,
    )
    .join('');
  return `<table class="grid"><colgroup>${cols}</colgroup><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function checklistBlock(
  block: Extract<Block, { kind: 'checklist' }>,
  state: RenderForm['checklist'],
): string {
  const h = block.headings;
  const rows = block.rows
    .map((row: KitChecklistRow, n) => {
      const s = state?.[row.key];
      const remarks = s && !s.applies ? 'Not applicable' : (s?.remarks ?? '');
      return `<tr><td>${n + 1}</td><td>${escapeHtml(row.description)}</td><td>${escapeHtml(row.requirement)}</td><td class="center">${box(s?.submitted ?? false)}</td><td class="center">${box(s?.verified ?? false)}</td><td>${escapeHtml(remarks)}</td></tr>`;
    })
    .join('');
  return `<table class="grid checklist"><thead><tr><th>#</th><th>${escapeHtml(h.description)}</th><th>${escapeHtml(h.requirement)}</th><th>${escapeHtml(h.submitted)}</th><th>${escapeHtml(h.verified)}</th><th>${escapeHtml(h.remarks)}</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function indexBlock(
  block: Extract<Block, { kind: 'index' }>,
  entries: readonly IndexEntry[],
): string {
  const h = block.headings;
  const rows = entries
    .map(
      (e) =>
        `<tr><td>${escapeHtml(e.code)}</td><td>${escapeHtml(e.title)}</td><td>${escapeHtml(e.applicability)}</td><td class="center">${
          e.applies === 'not' ? 'Not applicable' : box(e.done)
        }</td></tr>`,
    )
    .join('');
  return `<table class="grid index"><thead><tr><th>${escapeHtml(h.code)}</th><th>${escapeHtml(h.title)}</th><th>${escapeHtml(h.applicability)}</th><th>${escapeHtml(h.status)}</th></tr></thead><tbody>${rows}</tbody></table>`;
}

const LINE_LABELS: Record<SignatureSlot['lines'][number], string> = {
  name: 'Name',
  date: 'Date',
  place: 'Place',
  designation: 'Designation',
  code: 'Employee code',
};

function signatureSlot(scope: Scope, slot: SignatureSlot, mark: SignatureMark | undefined): string {
  const signed = !mark
    ? '<div class="sign-space">Signature</div>'
    : mark.how === 'online'
      ? `<div class="signed">Signed online by ${escapeHtml(mark.name)} on ${printDate(mark.on)}${
          mark.reference ? `<br>Ref ${escapeHtml(mark.reference)}` : ''
        }</div>`
      : `<div class="signed">Signed on paper, scan on file (${printDate(mark.on)})</div>`;
  const lines = slot.lines
    .map((line) => {
      let value = '';
      if (mark && line === 'name') value = mark.name;
      if (mark && line === 'date') value = printDate(mark.on);
      // The record's code is the joiner's: another signer writes their own in ink.
      if (line === 'code' && slot.party === 'joiner')
        value = textOf(scope, 'job.employeeCode', false);
      return `<div class="line">${LINE_LABELS[line]}: ${value ? escapeHtml(value) : '<span class="blank"></span>'}</div>`;
    })
    .join('');
  return `<div class="slot"><div class="slot-title">${escapeHtml(slot.title)}</div>${
    slot.statement ? `<div class="statement">${prose(scope, slot.statement)}</div>` : ''
  }${signed}${lines}</div>`;
}

export function renderBlock(
  scope: Scope,
  block: Block,
  extra: Pick<RenderForm, 'marks' | 'checklist'> & { index?: readonly IndexEntry[] },
): string {
  switch (block.kind) {
    case 'heading':
      return `<h2>${escapeHtml(block.text)}</h2>`;
    case 'text':
      return `<p${block.note ? ' class="note"' : ''}>${prose(scope, block.text)}</p>`;
    case 'fields':
      return fieldsBlock(scope, block.columns ?? 2, block.fields);
    case 'ticks': {
      const value = rawOf(scope, block.answer);
      const listed = value !== null && block.options.some((o) => o.values.includes(value));
      let other = '';
      if (block.other) {
        const detail = block.other.answer
          ? textOf(scope, block.other.answer, false)
          : value !== null && !listed
            ? // Through the same door as any field: a sealed number stays masked here.
              textOf(scope, block.answer, false)
            : '';
        other = `<span class="tick">${box(value !== null && !listed)} ${escapeHtml(block.other.label)}: ${filled(detail)}</span>`;
      }
      return `<div class="ticks">${
        block.label ? `<span class="label">${escapeHtml(block.label)}</span> ` : ''
      }${tickList(block.options, value)} ${other}</div>`;
    }
    case 'table':
      return tableBlock(scope, block);
    case 'strike':
      return `<ol class="strike">${block.lines
        .map((line) => {
          const value = line.answer ? rawOf(scope, line.answer) : null;
          const struck =
            line.answer !== undefined && value !== null && !(line.keepWhen ?? []).includes(value);
          const body = prose(scope, line.text);
          return `<li>${struck ? `<s>${body}</s>` : body}</li>`;
        })
        .join('')}</ol>`;
    case 'checklist':
      return checklistBlock(block, extra.checklist);
    case 'index':
      return indexBlock(block, extra.index ?? []);
    case 'photo':
      return `<div class="photo">${escapeHtml(block.label)}</div>`;
    case 'signatures':
      return `<div class="signatures">${block.slots
        .map((slot) => signatureSlot(scope, slot, extra.marks[slot.id]))
        .join('')}</div>`;
  }
}

// ------------------------------------------------------------------------------------ pages

/**
 * The page's margins, stated once. The same box as the renderer keeps its footer in: a page rule
 * overrides the renderer's own margins, so the two must say the same.
 */
export const PAGE_MARGIN = { top: '16mm', right: '18mm', bottom: '24mm', left: '18mm' } as const;

// Print-only colours: the kit prints in black and grey whatever the app's theme is.
const css = (fontCss: string) => `
${fontCss}
@page { size: A4; margin: ${Object.values(PAGE_MARGIN).join(' ')}; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
:root { --type: ${TYPE_SIZE.standard}pt; --row: ${ROW_HEIGHT.standard}mm; }
/* The bundled face, placed the same on every machine: without geometric precision a Linux renderer
   rounds each letter to whole pixels, and a form that fills one page here runs to two there. */
body { margin: 0; color: #1D1D1F; font-family: Inter, sans-serif; text-rendering: geometricPrecision;
  font-size: var(--type); line-height: 1.3; font-variant-numeric: tabular-nums; }
.form { font-size: var(--type); }
.form + .form, .form.break { break-before: page; }
table { border-collapse: collapse; width: 100%; }
table.sheet > thead > tr > td, table.sheet > tbody > tr > td { padding: 0; border: 0; }
.head { display: flex; justify-content: space-between; gap: 12px; border-bottom: 2px solid #1D1D1F;
  padding-bottom: 4px; margin-bottom: 6px; }
.head .brand { display: flex; gap: 10px; align-items: flex-start; }
.head img.logo { height: 32px; width: auto; }
.head img.letterhead { max-width: 100%; max-height: 72px; }
.head .name { font-size: 1.3em; font-weight: 600; }
.head .small { font-size: 0.8em; line-height: 1.2; color: #55555A; }
.head .code { text-align: right; font-size: 0.9em; line-height: 1.2; white-space: nowrap; }
.head .code b { font-size: 1.2em; }
h1 { font-size: 1.35em; font-weight: 600; margin: 0; }
.subtitle { color: #55555A; margin-bottom: 0.5em; }
h2 { font-size: 1.1em; font-weight: 600; margin: 0.6em 0 0.25em; break-after: avoid; }
p { margin: 0 0 0.45em; orphans: 3; widows: 3; }
p.note { border: 1px solid #C7C7CC; padding: 3px 6px; display: flow-root; }
table.fields, table.grid { margin: 0 0 0.55em; }
table.grid th, table.grid td, table.fields td { border: 1px solid #C7C7CC;
  padding: calc(var(--row) * 0.08) 4px; height: var(--row);
  text-align: left; vertical-align: middle; overflow-wrap: break-word; }
table.grid th { background: #F2F2F4; font-weight: 600; }
table.grid tr, table.fields tr { break-inside: avoid; }
table.grid td.center { text-align: center; }
table.fields { table-layout: fixed; }
table.fields td.label { color: #55555A; }
.label { color: #55555A; }
.blank { display: inline-block; min-width: 70px; border-bottom: 1px solid #8E8E93; height: 1em; }
.filled { font-weight: 600; }
.ticks { margin: 0 0 0.45em; }
.tick { display: inline-block; margin-right: 10px; white-space: nowrap; }
.box { display: inline-block; width: 1.1em; height: 1.1em; border: 1px solid #1D1D1F;
  font-size: 0.85em; line-height: 1em; text-align: center; vertical-align: -0.15em; }
.photo { float: right; width: 28mm; height: 34mm; border: 1px solid #8E8E93; margin: 0 0 4px 8px;
  display: flex; align-items: center; justify-content: center; text-align: center; font-size: 0.85em;
  color: #55555A; padding: 4px; }
ol.strike { margin: 0 0 0.45em; padding-left: 0; list-style: none; }
.signatures { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 0.8em; break-inside: avoid;
  clear: both; }
.slot { flex: 1 1 28%; min-width: 45mm; }
.slot-title { font-weight: 600; }
.statement { font-size: 0.9em; color: #55555A; }
.sign-space { height: calc(var(--row) * 1.6); border-bottom: 1px solid #1D1D1F; display: flex;
  align-items: flex-end; font-size: 0.85em; color: #55555A; margin-bottom: 2px; }
.signed { min-height: calc(var(--row) * 1.6); border-bottom: 1px solid #1D1D1F; font-size: 0.9em;
  margin-bottom: 2px; }
.line { display: inline-block; margin: 1px 10px 0 0; }
.keep { break-inside: avoid; }
.new-page { break-before: page; }
.stamp { margin: 3px 0 0; font-size: 0.8em; color: #55555A; clear: both; }
`;

function header(ctx: RenderContext, form: FormDefinition | null): string {
  const { branding, kit } = ctx;
  const entity = branding.entity;
  const brand = branding.letterheadDataUri
    ? `<img class="letterhead" alt="" src="${branding.letterheadDataUri}">`
    : `<div class="brand">${
        branding.logoDataUri ? `<img class="logo" alt="" src="${branding.logoDataUri}">` : ''
      }<div><div class="name">${escapeHtml(entity.legalName)}</div>${[
        kit.strapline,
        ...(kit.addresses && kit.addresses.length > 0
          ? kit.addresses
          : [entity.addressLines.join(', ')]),
        kit.contactLine,
      ]
        .filter((line): line is string => Boolean(line))
        .map((line) => `<div class="small">${escapeHtml(line)}</div>`)
        .join('')}</div></div>`;
  const code = form
    ? `<div class="code"><b>${escapeHtml(form.code)}</b>${[
        form.departmentLabel,
        form.documentNumber ? `Doc. no. ${form.documentNumber}` : '',
        form.revision ? `Rev. ${form.revision}` : '',
      ]
        .filter((line): line is string => Boolean(line))
        .map((line) => `<div>${escapeHtml(line)}</div>`)
        .join('')}</div>`
    : '';
  return `<div class="head">${brand}${code}</div>`;
}

/** The form's own type size and row height, for everything on its pages. */
const densityOf = (layout: PageLayout | undefined) =>
  layout?.typeSize || layout?.rowHeight
    ? ` style="--type: ${Number(layout.typeSize ?? TYPE_SIZE.standard)}pt; --row: ${Number(layout.rowHeight ?? ROW_HEIGHT.standard)}mm"`
    : '';

/**
 * The blocks as they print. A signature box never goes to a new page without the text it signs: it
 * is kept with the block before it, and the code line with whatever ends the form.
 */
function bodyOf(blocks: readonly Block[], draw: (block: Block) => string, end: string): string {
  const chunks: { html: string[]; signed: boolean; newPage: boolean }[] = [];
  for (const block of blocks) {
    const last = chunks.at(-1);
    if (block.kind === 'signatures' && last) {
      last.html.push(draw(block));
      last.signed = true;
    } else {
      chunks.push({
        html: [draw(block)],
        signed: block.kind === 'signatures',
        // The first block is at the top of a page already.
        newPage: Boolean(block.newPage) && chunks.length > 0,
      });
    }
  }
  chunks.at(-1)?.html.push(end);
  return chunks
    .map((chunk, i) => {
      const classes = [
        chunk.signed || i === chunks.length - 1 ? 'keep' : '',
        chunk.newPage ? 'new-page' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const html = chunk.html.join('\n');
      return classes ? `<div class="${classes}">${html}</div>` : html;
    })
    .join('\n');
}

/** A form that states its pages carries its code, so the worker can count them in what it prints. */
const countedAs = (code: string | undefined, layout: PageLayout | undefined) =>
  code !== undefined && layout?.pages
    ? ` data-form="${escapeHtml(code)}" data-pages="${Number(layout.pages)}"`
    : '';

const sheet = (head: string, body: string, layout?: PageLayout, code?: string) =>
  `<section class="form"${countedAs(code, layout)}${densityOf(layout)}><table class="sheet"><thead><tr><td>${head}</td></tr></thead><tbody><tr><td>${body}</td></tr></tbody></table></section>`;

const titleBlock = (title: string, subtitle: string | undefined) =>
  `<h1>${escapeHtml(title)}</h1><div class="subtitle">${escapeHtml(subtitle ?? '')}</div>`;

export const REFERENCE_COPY =
  'Some numbers or amounts are hidden on this page. It is a reference copy: not the signed form, and not one to sign.';

/** What the page is: its code, its revision and the fingerprint of the answers on it. */
const stampLine = (form: FormDefinition, stamp: string | undefined) =>
  stamp
    ? `<p class="stamp">${escapeHtml(form.code)} · revision ${escapeHtml(form.revision || '—')} · answers fingerprint ${escapeHtml(stamp)}</p>`
    : '';

function formSection(ctx: RenderContext, item: RenderForm): string {
  const scope: Scope = {
    own: ctx.kit.answers,
    data: item.data,
    inFull: item.inFull ?? NOTHING,
  };
  const drawn = item.referenceOnly ? { ...item, marks: {} } : item;
  const body = bodyOf(
    item.form.blocks,
    (block) => renderBlock(scope, block, drawn),
    stampLine(item.form, item.stamp),
  );
  const notice = item.referenceOnly ? `<p class="note">${REFERENCE_COPY}</p>` : '';
  return sheet(
    header(ctx, item.form),
    `${titleBlock(item.form.title, item.form.subtitle)}${notice}${body}`,
    item.form.layout,
    item.form.code,
  );
}

function coverSection(ctx: RenderContext, cover: CoverInput): string {
  const scope: Scope = { own: ctx.kit.answers, data: cover.data, inFull: NOTHING };
  const body = ctx.kit.cover.blocks
    .map((b) => renderBlock(scope, b, { marks: {}, index: cover.index }))
    .join('\n');
  return sheet(
    header(ctx, null),
    `${titleBlock(ctx.kit.cover.title, ctx.kit.cover.subtitle)}${body}`,
    ctx.kit.cover.layout,
    '',
  );
}

export interface CoverInput {
  data: KitData;
  index: IndexEntry[];
}

export function documentHtml(ctx: RenderContext, title: string, sections: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">
<title>${escapeHtml(title)}</title>
<style>${css(ctx.fontCss)}</style></head>
<body>${sections}</body></html>`;
}

/** The kit, or some of it, as one document: page numbers run through whatever is in it. */
export function renderKitHtml(
  ctx: RenderContext,
  input: { title: string; cover?: CoverInput | undefined; forms: readonly RenderForm[] },
): string {
  const sections = [
    ...(input.cover ? [coverSection(ctx, input.cover)] : []),
    ...input.forms.map((f) => formSection(ctx, f)),
  ];
  return documentHtml(ctx, input.title, sections.join('\n'));
}

// ------------------------------------------------------------------------------------ one party's part

/** The answers a block shows or asks for. */
export function blockRefs(block: Block): string[] {
  switch (block.kind) {
    case 'text':
      return [...block.text.matchAll(PLACEHOLDER)].flatMap((m) => {
        const p = parsePlaceholder(m[1]!);
        return p ? [p.answer] : [];
      });
    case 'fields':
      return block.fields.map((f) => f.answer);
    case 'ticks':
      return [block.answer, ...(block.other?.answer ? [block.other.answer] : [])];
    case 'table':
      return block.columns.flatMap((c) => (c.answer ? [c.answer] : []));
    case 'strike':
      return block.lines.flatMap((l) => [
        ...(l.answer ? [l.answer] : []),
        ...blockRefs({ kind: 'text', text: l.text }),
      ]);
    case 'signatures':
      return block.slots.flatMap((s) =>
        s.statement ? blockRefs({ kind: 'text', text: s.statement }) : [],
      );
    default:
      return [];
  }
}

/** What an exit clearance says, printed on the line signed when the person leaves. */
export const EXIT_REFS = ['exit.assetsReturned', 'exit.clearedBy', 'exit.clearedOn'] as const;
const isExit = (ref: string) => (EXIT_REFS as readonly string[]).includes(ref);

/**
 * The part of a form one office signer fills and signs: the blocks that hold their own answers, with
 * every column and box of anyone else's taken out, and their signature box. With `atExit`, the sheet
 * signed when the person leaves: the return line and the boxes signed then.
 */
export function partBlocks(
  form: FormDefinition,
  party: Party,
  own: readonly AnswerDef[],
  atExit = false,
): Block[] {
  const mine = (ref: string) => (atExit ? isExit(ref) : answerInfo(ref, own)?.by === party);
  const out: Block[] = [];
  for (const block of form.blocks) {
    if (block.kind === 'fields') {
      const fields = block.fields.filter((f) => mine(f.answer));
      if (fields.length > 0) out.push({ ...block, fields });
    } else if (block.kind === 'ticks') {
      if (!mine(block.answer)) continue;
      const theirs = { ...block };
      if (theirs.other?.answer && !mine(theirs.other.answer)) delete theirs.other;
      out.push(theirs);
    } else if (block.kind === 'table') {
      if (!block.columns.some((c) => c.answer && mine(c.answer))) continue;
      // Their own columns and the company's wording; a column of the record or of another is left out.
      const columns = block.columns.filter((c) => (c.answer ? mine(c.answer) : !c.field));
      out.push({ ...block, columns, ...(block.source ? { numbered: true } : {}) });
    } else if (block.kind === 'signatures') {
      const slots = block.slots.filter((s) => s.party === party && Boolean(s.atExit) === atExit);
      if (slots.length > 0) out.push({ ...block, slots });
    }
  }
  return out;
}

/** Who the sheet is about, on every office part. */
const PART_HEAD = ['person.fullName', 'job.employeeCode'];

/**
 * The record as an office signer's part may see it: their own answers, who the sheet is about, and
 * of a list they answer against only how many lines it has. Nothing of the joiner's can leak through
 * a blank or a column, because it is not here.
 */
export function partData(
  data: KitData,
  form: FormDefinition,
  party: Party,
  own: readonly AnswerDef[],
  atExit = false,
): KitData {
  const out = emptyKitData();
  for (const [key, value] of Object.entries(data.values)) {
    const ref = key.split('#')[0]!;
    if (PART_HEAD.includes(ref) || answerInfo(ref, own)?.by === party || (atExit && isExit(ref))) {
      out.values[key] = value;
      if (data.masked[key] !== undefined) out.masked[key] = data.masked[key];
    }
  }
  for (const block of partBlocks(form, party, own, atExit)) {
    if (block.kind !== 'table' || !block.source) continue;
    out.rows[block.source] = (data.rows[block.source] ?? []).map((row) => ({
      key: row.key,
      fields: {},
    }));
  }
  return out;
}

export function renderPartHtml(
  ctx: RenderContext,
  input: {
    form: FormDefinition;
    party: Party;
    data: KitData;
    marks: Record<string, SignatureMark | undefined>;
    /** The joiner's signature this part belongs to, when the joiner has signed online. */
    joinerReference: string | null;
    stamp: string | undefined;
    atExit?: boolean | undefined;
  },
): string {
  const atExit = input.atExit ?? false;
  const data = partData(input.data, input.form, input.party, ctx.kit.answers, atExit);
  const entered = new Set(
    ctx.kit.answers.filter((a) => a.by === input.party).map((a) => `own.${a.key}`),
  );
  const scope: Scope = { own: ctx.kit.answers, data, inFull: NOTHING, entered };
  const who = [textOf(scope, 'person.fullName', false), textOf(scope, 'job.employeeCode', false)]
    .filter(Boolean)
    .join(' · ');
  const body = bodyOf(
    partBlocks(input.form, input.party, ctx.kit.answers, atExit),
    (block) => renderBlock(scope, block, { marks: input.marks }),
    stampLine(input.form, input.stamp),
  );
  const reference = input.joinerReference
    ? `<p class="note">The joiner signed this form under reference ${escapeHtml(input.joinerReference)}.</p>`
    : '';
  return documentHtml(
    ctx,
    `${input.form.code} ${input.form.title}`,
    sheet(
      header(ctx, input.form),
      `${titleBlock(input.form.title, input.form.subtitle)}<p class="filled">${escapeHtml(who)}</p>${reference}${body}`,
      input.form.layout,
    ),
  );
}
