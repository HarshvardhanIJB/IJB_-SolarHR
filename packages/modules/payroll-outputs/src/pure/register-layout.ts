/* eslint-disable solarhr-design/no-raw-design-values -- the printed register has no theme: its colours are ink, hairline and a paper shade. */
import {
  daysInMonth,
  daysText,
  escapeText as esc,
  fillTitle,
  groupLines,
  leaveValue,
  matchCode,
  MIN_TYPE_PT,
  money,
  rowFor,
  type LayoutColumn,
  type PayslipLayout,
  type RegisterFigure,
  type RegisterLayout,
  inWords,
  marginsOf,
} from './layout-model';
import { textEms } from './glyphs';
import { sum } from './money';
import { registerColumns, type LineEffect, type RegisterPerson, type StoredLine } from './register';

/*
 * The salary register in a company's own columns. The same table is drawn as PDF and written as
 * Excel. Amounts are the stored ones added up; a pay line that no column shows gets an "other"
 * column, so none is ever left out.
 */

export type TableCell =
  | { kind: 'text'; value: string }
  | { kind: 'money'; value: bigint | null }
  | { kind: 'days'; value: number | null };

export interface TableColumn {
  /** The layout column it came from, and a suffix where one column became several. */
  key: string;
  source: string;
  label: string;
  kind: TableCell['kind'];
  shade: boolean;
  total: boolean;
  decimals: 0 | 2;
  /** Says whose row it is (number, code, name): repeated on every sheet. */
  identity: boolean;
}

export interface RegisterTable {
  title: string;
  days: string;
  columns: TableColumn[];
  rows: TableCell[][];
  /** One cell per column; empty text where the column has no total. */
  totals: TableCell[];
  summary: { label: string; value: TableCell; decimals: 0 | 2 }[];
  notes: string[];
  /** Said under the totals when the columns do not show what the run pays; null when they do. */
  closing: string | null;
  paper: Pick<RegisterLayout, 'page' | 'typeSize' | 'fit' | 'marginMm' | 'pageLines'>;
  /** How core draws the top of the page. */
  frame: 'letterhead' | 'logo_name';
}

interface Spec extends Omit<TableColumn, 'source' | 'identity'> {
  source: string;
  of: (p: RegisterPerson, index: number) => TableCell;
}

const text = (value: string | null | undefined): TableCell => ({
  kind: 'text',
  value: value ?? '',
});
const amount = (value: bigint | null): TableCell => ({ kind: 'money', value });
const days = (value: number | null): TableCell => ({ kind: 'days', value });

const IDENTITY_FIELDS: readonly string[] = ['serial', 'employeeCode', 'name'];

/** A day count stored as text ("30.5") in thousandths. */
const milli = (value: string | undefined): number | null =>
  value === undefined ? null : Math.round(Number(value) * 1000);

const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDay = (iso: string) => `${Number(iso.slice(8))} ${SHORT[Number(iso.slice(5, 7)) - 1]}`;

const takes = (patterns: readonly string[], line: StoredLine) =>
  rowFor([{ lines: patterns }], line.code) !== null;

const taken = (p: RegisterPerson, patterns: readonly string[]) =>
  sum(p.lines.filter((l) => takes(patterns, l)).map((l) => l.amount));

const FIELD_KIND: Record<string, TableCell['kind']> = {
  daysInMonth: 'days',
  presentDays: 'days',
  paidDays: 'days',
  lopDays: 'days',
  weeklyOffs: 'days',
  arrearDays: 'days',
  holidays: 'days',
};

function fieldCell(field: string, p: RegisterPerson, index: number, periodFrom: string): TableCell {
  const f = p.facts;
  switch (field) {
    case 'serial':
      return text(String(index + 1));
    case 'employeeCode':
      return text(p.employeeCode);
    case 'name':
      return text(p.name);
    case 'designation':
      return text(f?.title);
    case 'department':
      return text(f?.department);
    case 'location':
      return text(f?.location);
    case 'daysInMonth':
      return days(daysInMonth(periodFrom) * 1000);
    case 'presentDays':
      return days(f?.presentMilli ?? null);
    case 'paidDays':
      return days(milli(p.time?.payableDays));
    case 'lopDays':
      return days(milli(p.time?.lopDays));
    case 'weeklyOffs':
      return days(
        f?.weeklyOffs === undefined || f.weeklyOffs === null ? null : f.weeklyOffs * 1000,
      );
    case 'holidays':
      return days(f?.holidays === undefined || f.holidays === null ? null : f.holidays * 1000);
    default:
      return days(f?.arrearMilli ?? null);
  }
}

const TOTAL_EFFECT = { gross: 'gross', deductions: 'deductions', net: 'net' } as const;

interface Context {
  layout: RegisterLayout;
  payslip: PayslipLayout;
  people: readonly RegisterPerson[];
  periodFrom: string;
}

const base = (c: LayoutColumn) => ({
  key: c.key,
  source: c.key,
  label: c.label,
  shade: c.shade,
  total: c.total,
  decimals: c.decimals,
});

/** One column per earning, in the payslip's order. */
function earningColumns(c: LayoutColumn, context: Context): Spec[] {
  const lines = context.people.flatMap((p) => p.lines.filter((l) => l.effect === 'earning'));
  const rows = context.payslip.earnings;
  const make = (key: string, label: string, codes: ReadonlySet<string>): Spec => ({
    ...base(c),
    key: `${c.key}.${key}`,
    label,
    kind: 'money',
    of: (p) =>
      amount(
        sum(
          p.lines
            .filter((l) => l.effect === 'earning' && codes.has(matchCode(l.code)))
            .map((l) => l.amount),
        ),
      ),
  });
  if (rows.length === 0)
    return registerColumns(context.people)
      .filter((col) => col.effect === 'earning')
      .map((col, i) => ({
        ...base(c),
        key: `${c.key}.${i}`,
        label: col.label,
        kind: 'money' as const,
        of: (p: RegisterPerson) =>
          amount(
            sum(
              p.lines
                .filter(
                  (l) =>
                    l.effect === 'earning' &&
                    (l.code === col.key || `${l.section}:${l.effect}` === col.key),
                )
                .map((l) => l.amount),
            ),
          ),
      }));
  // Group every code any person has, so each of the company's rows knows which codes it takes.
  const codes = [...new Set(lines.map((l) => matchCode(l.code)))];
  return groupLines(rows, codes, (code) => code, context.layout.otherEarningsLabel).map((row, i) =>
    make(String(i), row.label, new Set(row.items)),
  );
}

/** A column of lines, split at a rule change when the lines carry their parts. */
function lineColumns(c: LayoutColumn, context: Context): Spec[] {
  if (c.source.type !== 'lines') return [];
  const patterns = c.source.lines;
  const whole: Spec = {
    ...base(c),
    kind: 'money',
    of: (p) => amount(taken(p, patterns)),
  };
  if (!c.source.splitByRuleChange) return [whole];
  const matched = context.people.flatMap((p) => p.lines.filter((l) => takes(patterns, l)));
  const starts = [
    ...new Set(matched.flatMap((l) => (l.parts ?? []).map((part) => part.from))),
  ].sort();
  if (starts.length < 2) return [whole];
  const columns: Spec[] = starts.map((from, i) => {
    const next = starts[i + 1];
    const upto = next
      ? shortDay(new Date(Date.parse(`${next}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10))
      : null;
    const when =
      i === 0
        ? `upto ${upto!}`
        : upto
          ? `from ${shortDay(from)} upto ${upto}`
          : `from ${shortDay(from)}`;
    return {
      ...base(c),
      key: `${c.key}.${i}`,
      label: `${c.label} ${when}`,
      kind: 'money',
      of: (p) =>
        amount(
          sum(
            p.lines
              .filter((l) => takes(patterns, l))
              .flatMap((l) => l.parts ?? [])
              .filter((part) => part.from === from)
              .map((part) => part.amount),
          ),
        ),
    };
  });
  // A line with no parts cannot be split: it is shown beside them, not guessed into one.
  if (matched.some((l) => !l.parts?.length))
    columns.push({
      ...base(c),
      key: `${c.key}.whole`,
      label: `${c.label} (not split)`,
      kind: 'money',
      of: (p) =>
        amount(
          sum(p.lines.filter((l) => takes(patterns, l) && !l.parts?.length).map((l) => l.amount)),
        ),
    });
  return columns;
}

function columnsOf(c: LayoutColumn, context: Context): Spec[] {
  const source = c.source;
  switch (source.type) {
    case 'earningRows':
      return earningColumns(c, context);
    case 'lines':
      return lineColumns(c, context);
    case 'field':
      return [
        {
          ...base(c),
          kind: FIELD_KIND[source.field] ?? 'text',
          of: (p, i) => fieldCell(source.field, p, i, context.periodFrom),
        },
      ];
    case 'leave':
      return [
        {
          ...base(c),
          kind: 'days',
          of: (p) =>
            days(p.facts?.leave ? leaveValue(p.facts.leave, source.types, source.measure) : null),
        },
      ];
    case 'total':
      return [
        {
          ...base(c),
          kind: 'money',
          of: (p) => {
            if (source.total === 'released') return amount(p.releasedNet);
            if (source.total === 'paid') return amount(p.payNet);
            return amount(
              source.total === 'employer'
                ? p.totals.employerContributions
                : p.totals[TOTAL_EFFECT[source.total]],
            );
          },
        },
      ];
    case 'figure':
      return [
        {
          ...base(c),
          kind: 'money',
          of: (p) => amount(figureOf(source.figure, source.lines, p)),
        },
      ];
  }
}

/** A figure from its source; cost to company only when both figures it adds are there. */
function figureOf(
  figure: RegisterFigure,
  lines: readonly string[],
  p: RegisterPerson,
): bigint | null {
  const figures = p.facts?.figures;
  if (figure !== 'costToCompany') return figures?.[figure] ?? null;
  const gratuity = figures?.gratuityProvision;
  const insurance = figures?.insuranceCost;
  if (gratuity === undefined || insurance === undefined) return null;
  return p.totals.gross + taken(p, lines) + gratuity + insurance;
}

/** The lines of an effect that no column of the layout shows, as one more column. */
function otherColumn(effect: LineEffect, label: string, context: Context): Spec | null {
  const columns = context.layout.columns;
  // The earning columns of the payslip's order already take every earning.
  if (effect === 'earning' && columns.some((c) => c.source.type === 'earningRows')) return null;
  const patterns = columns.flatMap((c) => (c.source.type === 'lines' ? c.source.lines : []));
  const missed = (l: StoredLine) => l.effect === effect && !takes(patterns, l);
  if (!context.people.some((p) => p.lines.some(missed))) return null;
  return {
    key: `other.${effect}`,
    source: `other.${effect}`,
    label,
    kind: 'money',
    shade: false,
    total: true,
    decimals: 2,
    of: (p) => amount(sum(p.lines.filter(missed).map((l) => l.amount))),
  };
}

const sumCells = (column: Spec | TableColumn, cells: readonly TableCell[]): TableCell => {
  if (column.kind === 'money') {
    const values = cells.map((c) => (c.kind === 'money' ? c.value : null));
    return amount(values.some((v) => v === null) ? null : sum(values as bigint[]));
  }
  if (column.kind === 'days') {
    const values = cells.map((c) => (c.kind === 'days' ? c.value : null));
    return days(
      values.some((v) => v === null) ? null : (values as number[]).reduce((a, b) => a + b, 0),
    );
  }
  return text('');
};

/**
 * A register never stays silent about money that moves differently from its columns, and always
 * prints a total of the run: with pay held or released, or anything paid that is not the net, a
 * layout that does not total the columns for it gets the figures in a closing line, whatever it says
 * itself. So does one that totals neither the net nor what is paid.
 */
function closingLine(layout: RegisterLayout, people: readonly RegisterPerson[]): string | null {
  const held = sum(people.map((p) => p.heldNet));
  const released = sum(people.map((p) => p.releasedNet));
  const paid = sum(people.map((p) => p.payNet));
  const net = sum(people.map((p) => p.totals.net));
  // A column whose total is switched off says nothing about the run.
  const totalled = (total: 'net' | 'released' | 'paid') =>
    layout.columns.some((c) => c.total && c.source.type === 'total' && c.source.total === total);
  const differs = held > 0n || released > 0n || paid !== net;
  const columnsSayIt = differs
    ? totalled('paid') && (released === 0n || totalled('released'))
    : totalled('net') || totalled('paid');
  if (columnsSayIt) return null;
  const said = (label: string, paise: bigint) =>
    `${label} ${money(paise, 2, true)} (${inWords(paise, 'rupees_first', 2)})`;
  const figures = [
    ...(differs ? [said('Held this month', held), said('Released this month', released)] : []),
    said('Paid by this run', paid),
  ];
  return `${figures.join('. ')}. Paid by this run includes cash and cheque: it is not the bank file’s total.`;
}

export function registerTable(
  layout: RegisterLayout,
  payslip: PayslipLayout,
  people: readonly RegisterPerson[],
  periodFrom: string,
): RegisterTable {
  const context: Context = { layout, payslip, people, periodFrom };
  const specs = layout.columns.flatMap((c) => columnsOf(c, context));
  // Each "other" column goes before the total it belongs to.
  const insert = (column: Spec | null, total: string) => {
    if (!column) return;
    const at = specs.findIndex((s) => {
      const source = layout.columns.find((c) => c.key === s.source)?.source;
      return source?.type === 'total' && source.total === total;
    });
    if (at === -1) specs.push(column);
    else specs.splice(at, 0, column);
  };
  insert(otherColumn('earning', layout.otherEarningsLabel, context), 'gross');
  insert(otherColumn('deduction', layout.otherDeductionsLabel, context), 'deductions');
  insert(otherColumn('employer', layout.otherEmployerLabel, context), 'employer');

  const rows = people.map((p, i) => specs.map((s) => s.of(p, i)));
  const totals = specs.map((s, i) =>
    s.total
      ? sumCells(
          s,
          rows.map((r) => r[i]!),
        )
      : text(i === 0 ? layout.totalsLabel : ''),
  );
  const summary = layout.summary.map((item) => {
    if (item.value.type === 'people')
      return { label: item.label, value: text(String(people.length)), decimals: 2 as const };
    const key = item.value.key;
    const at = specs.flatMap((s, i) => (s.source === key ? [i] : []));
    const column = specs[at[0]!];
    return {
      label: item.label,
      value: column
        ? sumCells(
            column,
            rows.flatMap((r) => at.map((i) => r[i]!)),
          )
        : amount(0n),
      decimals: column?.decimals ?? (2 as const),
    };
  });

  const notes: string[] = [];
  const blank = specs.filter(
    (s, i) =>
      layout.columns.find((c) => c.key === s.source)?.source.type === 'figure' &&
      rows.some((r) => r[i]!.kind === 'money' && (r[i] as { value: bigint | null }).value === null),
  );
  if (blank.length)
    notes.push(
      `Blank: the product does not hold ${blank.map((s) => s.label).join(', ')} per person yet.`,
    );
  const held = people.filter((p) => p.state === 'held').length;
  if (held)
    notes.push(
      `The pay of ${held} ${held === 1 ? 'person is' : 'people is'} held: it is in the figures above and not yet paid.`,
    );

  return {
    closing: closingLine(layout, people),
    title: fillTitle(layout.title, periodFrom),
    days: layout.daysLabel ? `${layout.daysLabel}: ${daysInMonth(periodFrom)}` : '',
    columns: specs.map(({ of: _of, ...column }) => {
      const source = layout.columns.find((c) => c.key === column.source)?.source;
      return {
        ...column,
        identity: source?.type === 'field' && IDENTITY_FIELDS.includes(source.field),
      };
    }),
    rows,
    totals,
    summary,
    notes,
    paper: {
      page: layout.page,
      typeSize: layout.typeSize,
      fit: layout.fit,
      ...(layout.marginMm ? { marginMm: layout.marginMm } : {}),
      ...(layout.pageLines ? { pageLines: layout.pageLines } : {}),
    },
    frame: layout.frame === 'letterhead' ? 'letterhead' : 'logo_name',
  };
}

/** A cell as printed. A blank stays blank. */
export function cellText(cell: TableCell, decimals: 0 | 2): string {
  if (cell.kind === 'text') return cell.value;
  if (cell.value === null) return '';
  return cell.kind === 'days' ? daysText(cell.value) : money(cell.value, decimals, false);
}

/*
 * A register is wide. No word in it is ever broken, and its type is never smaller than the
 * smallest allowed. It goes on the company's paper (A4 or A3, on its side) either carried onto
 * further sheets, each repeating whose row it is, or all on one, the type shrinking to fit.
 */

/** How wide each paper is on its side, millimetres. */
const SHEET_MM = { A4: 297, A3: 420 } as const;
/** What the layout's side margins leave to print across, with a little to spare. */
const across = (paper: RegisterTable['paper']) => {
  const margins = marginsOf(paper);
  return SHEET_MM[paper.page] - margins.left - margins.right - 2;
};
const MM_PER_PT = 0.3528;
/** A cell's padding and rules, millimetres. */
const CELL_MM = 1;
/** A name wider than this, in ems, wraps between its words. */
const TEXT_RUN = 8;

/** The widest piece that cannot wrap: a line may break at a space, or after a slash. */
const widestWord = (text: string, bold: boolean) =>
  Math.max(0, ...text.split(/\s+|(?<=\/)/).map((word) => textEms(word, bold)));

/** Lengths to assume for figures, in characters, where the real ones are not known yet. */
export interface FigureLengths {
  money: number;
  days: number;
}

/**
 * What a column needs, in ems, from the text it will hold: the widest word of its heading, and its
 * widest cell (a figure whole on one line; a name up to a length, then by its words). The heading
 * and the totals row print bold and are measured so.
 */
function emsOf(table: RegisterTable, index: number, assumed?: FigureLengths): number {
  const column = table.columns[index]!;
  const cell = (value: TableCell, bold: boolean) => {
    const text = cellText(value, column.decimals);
    return column.kind === 'text'
      ? Math.max(widestWord(text, bold), Math.min(textEms(text, bold), TEXT_RUN))
      : textEms(text, bold);
  };
  const inCells =
    assumed && column.kind !== 'text'
      ? [textEms('8'.repeat(assumed[column.kind]), true)]
      : [...table.rows.map((r) => cell(r[index]!, false)), cell(table.totals[index]!, true)];
  return Math.max(widestWord(column.label, true), ...inCells, 1);
}

/** The type, in points, at which every column would fit across one sheet of the paper. */
export function typeToFit(table: RegisterTable, assumed?: FigureLengths): number {
  const ems = table.columns.reduce((sum, _, i) => sum + emsOf(table, i, assumed), 0);
  const points = (across(table.paper) - table.columns.length * CELL_MM) / (ems * MM_PER_PT);
  return Math.floor(points * 10) / 10;
}

export interface Sheet {
  /** Indexes into the table's columns, and the width of each in millimetres. */
  columns: number[];
  widths: number[];
}

export interface PrintPlan {
  typeSize: number;
  sheets: Sheet[];
  /** Set when one sheet was asked for and would need type under the smallest: what it would need. */
  tooSmall: number | null;
}

/** How a register goes onto its paper. */
export function printPlan(table: RegisterTable): PrintPlan {
  const { fit, typeSize } = table.paper;
  const fitting = fit === 'one_sheet' ? Math.min(typeSize, typeToFit(table)) : typeSize;
  const oneSheet = fit === 'one_sheet' && fitting >= MIN_TYPE_PT;
  const size = oneSheet ? fitting : typeSize;
  const widths = table.columns.map((_, i) => emsOf(table, i) * size * MM_PER_PT + CELL_MM);
  const sheet = (columns: number[]) => ({ columns, widths: columns.map((i) => widths[i]!) });
  const all = table.columns.map((_, i) => i);
  if (oneSheet) {
    // A company's register fills its sheet: the columns share the room left over in proportion.
    const spread = Math.max(1, across(table.paper) / widths.reduce((mm, width) => mm + width, 0));
    const filled = { columns: all, widths: widths.map((mm) => mm * spread) };
    return { typeSize: size, sheets: [filled], tooSmall: null };
  }

  const repeated = all.filter((i) => table.columns[i]!.identity);
  const used = (columns: number[]) => columns.reduce((mm, i) => mm + widths[i]!, 0);
  const sheets: number[][] = [];
  let current = [...repeated];
  for (const i of all.filter((n) => !table.columns[n]!.identity)) {
    // A sheet takes at least one column of its own, however wide it is.
    if (current.length > repeated.length && used(current) + widths[i]! > across(table.paper)) {
      sheets.push(current);
      current = [...repeated];
    }
    current.push(i);
  }
  sheets.push(current);
  return {
    typeSize: size,
    sheets: sheets.map(sheet),
    tooSmall: fit === 'one_sheet' ? fitting : null,
  };
}

/** The paper to ask core to draw and print the register on: the company's, on its side. */
export const paperOf = (table: Pick<RegisterTable, 'paper'>) => ({
  size: table.paper.page,
  orientation: 'landscape' as const,
  ...(table.paper.marginMm ? { marginMm: table.paper.marginMm } : {}),
});

/** The summary box, four figures to a row, so that it stays under a full sheet of people. */
function summaryRows(summary: RegisterTable['summary']): string {
  const cells = summary.map(
    (s) => `<td>${esc(s.label)}</td><td class="n">${esc(cellText(s.value, s.decimals))}</td>`,
  );
  const rows: string[] = [];
  for (let at = 0; at < cells.length; at += 4)
    rows.push(`<tr>${cells.slice(at, at + 4).join('')}</tr>`);
  return rows.join('');
}

/**
 * The register as a page. `mark` (a reprint's) heads every sheet and the summary, repeating on
 * each printed page, and closes the document.
 */
export function registerTableHtml(table: RegisterTable, mark?: string): string {
  const marked = (columns: number) =>
    mark ? `<tr><th class="mark" colspan="${columns}">${esc(mark)}</th></tr>` : '';
  const cls = (c: TableColumn) => `${c.kind === 'text' ? '' : 'n'}${c.shade ? ' s' : ''}`.trim();
  const row = (cells: readonly TableCell[], columns: readonly number[]) =>
    columns
      .map((i) => {
        const column = table.columns[i]!;
        return `<td class="${cls(column)}">${esc(cellText(cells[i]!, column.decimals))}</td>`;
      })
      .join('');
  const plan = printPlan(table);
  const drawn = plan.sheets
    .map(({ columns, widths }, at) => {
      const width = widths.reduce((a, b) => a + b, 0);
      const part =
        plan.sheets.length > 1 ? `<p class="part">${at + 1} / ${plan.sheets.length}</p>` : '';
      return `${part}<table class="sheet" style="width:${width.toFixed(1)}mm"><colgroup>${widths.map((mm) => `<col style="width:${mm.toFixed(1)}mm">`).join('')}</colgroup><thead>${marked(columns.length)}<tr>${columns.map((i) => `<th class="${cls(table.columns[i]!)}">${esc(table.columns[i]!.label)}</th>`).join('')}</tr></thead>
<tbody>${table.rows.map((r) => `<tr>${row(r, columns)}</tr>`).join('')}
<tr class="total">${row(table.totals, columns)}</tr></tbody></table>`;
    })
    .join('\n<div class="next"></div>\n');
  const notes =
    plan.tooSmall === null
      ? table.notes
      : [
          ...table.notes,
          `Printed over ${plan.sheets.length} sheets: on one ${table.paper.page} sheet the type would be ${plan.tooSmall} pt, under the ${MIN_TYPE_PT} pt smallest.`,
        ];
  return `<style>
.sr { font-size: ${plan.typeSize}pt; color: #000; }
.sr h1 { font-size: 11pt; text-align: center; margin: 0 0 2px; }
.sr .days { text-align: center; margin: 0 0 6px; }
.sr .part { text-align: right; margin: 0 0 2px; }
.sr .next { break-before: page; }
.sr table { border-collapse: collapse; margin: 0 0 10px; }
.sr table.sheet { margin-left: auto; margin-right: auto; }
.sr th, .sr td { border: 1px solid #555; padding: 1.5px 1px; text-align: left; vertical-align: top; background: none; overflow-wrap: normal; word-break: normal; }
.sr th { font-weight: 700; }
.sr .n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.sr th.n { white-space: normal; }
.sr .s { background: #E8E8ED; }
.sr thead { display: table-header-group; }
.sr tr { break-inside: avoid; }
/* The label and the figures of the totals stay on one line, whatever the machine's rounding. */
.sr tr.total td { font-weight: 700; white-space: nowrap; }
.sr .summary { width: auto; min-width: 45%; break-inside: avoid; }
.sr .note { margin: 0 0 3px; }
.sr .closing { font-weight: 700; margin: 0 0 6px; }
</style>
<div class="sr">
<h1>${esc(table.title)}</h1>
${table.days ? `<p class="days">${esc(table.days)}</p>` : ''}
${drawn}
${table.closing ? `<p class="closing">${esc(table.closing)}</p>` : ''}
${table.summary.length ? `<table class="summary"><thead>${marked(8)}</thead><tbody>${summaryRows(table.summary)}</tbody></table>` : ''}
${notes.map((n) => `<p class="note">${esc(n)}</p>`).join('')}
${mark ? `<p class="closing">${esc(mark)}</p>` : ''}
</div>`;
}
