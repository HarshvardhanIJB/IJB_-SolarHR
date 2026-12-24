/* eslint-disable solarhr-design/no-raw-design-values -- a printed paper has no theme: its colours are ink and hairline, as in core's letter layout. */
import {
  daysText,
  escapeText as esc,
  inWords,
  leaveValue,
  money,
  type PayslipLayout,
} from './layout-model';
import type { PayslipData } from './payslip';
import {
  carriedSection,
  companyRows,
  dayLabel,
  employerSection,
  fieldValue,
  notesHtml,
  rowAmount,
  taxSection,
  type FullValues,
  type SlipRowTotal,
} from './payslip-parts';

/*
 * The boxed payslip: a box of the employee's details, one table of earnings and deductions side by
 * side with totals, the net and its words, and a leave strip. Every word and row is the layout's.
 */

const CSS = `
.bx { font-size: 9.5pt; line-height: 1.4; color: #000; }
.bx .title { text-align: center; font-weight: 700; font-size: 12.5pt; margin: 0 0 8px; }
.bx table { width: 100%; border-collapse: collapse; margin: 0 0 10px; break-inside: avoid; }
.bx th, .bx td { border: 1px solid #333; padding: 3px 6px; text-align: left; vertical-align: top; background: none; font-weight: 400; }
.bx th, .bx tr.total td, .bx tr.net td { font-weight: 700; }
.bx .head th { text-align: center; }
.bx .n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.bx h2 { margin: 0 0 4px; font-size: 9.5pt; }
.bx .note { font-size: 8.5pt; margin: 0 0 4px; }
.bx .notes p { margin: 0 0 3px; font-size: 8.5pt; }
`;

export function boxedPayslipBody(
  d: PayslipData,
  layout: PayslipLayout,
  title: string,
  full: FullValues,
): string {
  const symbol = layout.symbol;
  const header = layout.header
    .map((row) => {
      const cells = row.map((f) => ({
        label: f.label,
        value: fieldValue(d, f.source, layout, full) || f.empty,
      }));
      if (cells.length === 1)
        return `<tr><td colspan="4">${esc(cells[0]!.label)}: ${esc(cells[0]!.value)}</td></tr>`;
      return `<tr>${cells.map((c) => `<td>${esc(c.label)}</td><td>${esc(c.value)}</td>`).join('')}</tr>`;
    })
    .join('');

  const rowsOf = (side: 'earnings' | 'deductions'): SlipRowTotal[] =>
    layout[side].length
      ? companyRows(
          layout[side],
          d[side],
          side === 'earnings' ? layout.otherEarningsLabel : layout.otherDeductionsLabel,
        )
      : d[side].map((l) => ({
          label: l.label,
          amount: l.amount,
          ytd: l.ytd,
          decimals: 2,
          empty: 'zero',
        }));
  const earnings = rowsOf('earnings');
  const deductions = rowsOf('deductions');
  const cell = (row: SlipRowTotal | undefined) =>
    row
      ? `<td>${esc(row.label)}</td><td class="n">${rowAmount(row, row.amount, symbol)}</td>`
      : '<td></td><td class="n"></td>';
  const pairs = Array.from(
    { length: Math.max(earnings.length, deductions.length) },
    (_, i) => `<tr>${cell(earnings[i])}${cell(deductions[i])}</tr>`,
  ).join('');

  const figure = (t: { decimals: 0 | 2 }, amount: bigint) => money(amount, t.decimals, symbol);
  const wordsRow = layout.words.show
    ? `<tr><td colspan="4">${esc([layout.words.label, inWords(d.totals.net, layout.words.style, layout.net.decimals)].filter(Boolean).join(' '))}</td></tr>`
    : '';

  const leave =
    layout.leave.length && d.days
      ? `<table class="leave"><tr>${layout.leave.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr><tr>${layout.leave
          .map(
            (c) =>
              `<td class="n">${d.leave ? daysText(leaveValue(d.leave, c.types, c.measure)) : ''}</td>`,
          )
          .join('')}</tr></table>`
      : '';

  const ytd = layout.sections.ytd
    ? `<div class="apart"><h2>Year to date</h2><table><tr><td>${esc(layout.gross.label)}</td><td class="n">${figure(layout.gross, d.totals.ytdGross)}</td><td>${esc(layout.totalDeductions.label)}</td><td class="n">${figure(layout.totalDeductions, d.totals.ytdDeductions)}</td><td>${esc(layout.net.label)}</td><td class="n">${figure(layout.net, d.totals.ytdNet)}</td></tr></table></div>`
    : '';
  const employer = layout.sections.employer
    ? employerSection(
        d,
        d.employerLines
          .map(
            (l) =>
              `<tr><td>${esc(l.label)}</td><td class="n">${money(l.amount, 2, symbol)}</td></tr>`,
          )
          .join(''),
      )
    : '';
  const bankAccount = full.bank ?? d.bank;
  const bank =
    layout.sections.bank && bankAccount
      ? `<p>Paid on ${dayLabel(d.payDate)} to ${esc(bankAccount)}</p>`
      : '';

  return `<style>${CSS}</style>
<div class="bx">
<div class="title">${esc(title)}</div>
<table class="head">${layout.headerHeading ? `<tr><th colspan="4">${esc(layout.headerHeading)}</th></tr>` : ''}${header}</table>
<table class="pay"><tr><th>${esc(layout.earningsHeading)}</th><th class="n">${esc(layout.amountHeading)}</th><th>${esc(layout.deductionsHeading)}</th><th class="n">${esc(layout.amountHeading)}</th></tr>
${pairs}
<tr class="total"><td>${esc(layout.gross.label)}</td><td class="n">${figure(layout.gross, d.totals.gross)}</td><td>${esc(layout.totalDeductions.label)}</td><td class="n">${figure(layout.totalDeductions, d.totals.deductions)}</td></tr>
<tr class="net"><td colspan="3">${esc(layout.net.label)}</td><td class="n">${figure(layout.net, d.totals.net)}</td></tr>
${wordsRow}</table>
${leave}${ytd}${carriedSection(d, symbol)}${employer}${layout.sections.tax ? taxSection(d, symbol) : ''}${bank}${layout.sections.notes ? `<div class="notes">${notesHtml(d)}</div>` : ''}
</div>`;
}
