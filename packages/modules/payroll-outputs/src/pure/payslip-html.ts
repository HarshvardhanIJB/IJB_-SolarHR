/* eslint-disable solarhr-design/no-raw-design-values -- the printed payslip has no theme: its colours are paper's (ink, grey, hairline), as in core's own letter layout. */
import {
  DEFAULT_PAYSLIP_LAYOUT,
  daysText,
  escapeText as esc,
  fillTitle,
  inWords,
  leaveValue,
  money,
  type PayslipLayout,
} from './layout-model';
import type { PayslipData, SlipLine } from './payslip';
import { boxedPayslipBody } from './payslip-boxed';
import {
  carriedSection,
  companyRows,
  dayLabel,
  employerSection,
  fieldValue,
  monthLabel,
  slipNotes,
  rowAmount,
  taxSection,
  type FullValues,
} from './payslip-parts';

export { dayLabel, monthLabel, type FullValues } from './payslip-parts';

/*
 * The payslip's print layout (the product's own; the company's letterhead is drawn around it by
 * core's layout from the legal entity). Words come from translation-free English here because the
 * paper is a document of record in English at launch; every value is escaped.
 */

const HELD = ' (held pay released)';

/**
 * The slip's document title and file name. A slip of released held pay says so in both, so it never
 * reads the same as the person's own slip for that month (a supplementary run for the held month has
 * both). A payment to someone after they left is a payment advice (WP-39).
 */
export const slipTitle = (
  d: Pick<PayslipData, 'period' | 'releasedFrom' | 'afterExit'> &
    Partial<Pick<PayslipData, 'kind'>>,
  layout: PayslipLayout = DEFAULT_PAYSLIP_LAYOUT,
) => {
  const words =
    layout.design === 'boxed'
      ? fillTitle(d.afterExit ? layout.adviceTitle : layout.title, d.period.from)
      : `${slipHeading(d)} ${monthLabel(d.period.from)}`;
  // A company's heading is the same every month: a slip that is not the month's own says so.
  const mark = layout.design === 'boxed' && d.kind && !d.afterExit ? KIND_WORDS[d.kind] : null;
  return `${words}${d.releasedFrom ? HELD : mark ? ` (${mark})` : ''}`;
};

export const slipFileName = (d: Pick<PayslipData, 'period' | 'releasedFrom' | 'afterExit'>) =>
  `${d.afterExit ? 'payment-advice' : 'payslip'}-${d.period.from.slice(0, 7)}${d.releasedFrom ? '-held-pay' : ''}.pdf`;

export const KIND_WORDS: Record<PayslipData['kind'], string | null> = {
  regular: null,
  supplementary: 'Supplementary payslip',
  off_cycle: 'Off-cycle payslip',
};

const SECTION_HEADINGS: Record<string, string> = {
  arrears: 'Arrears',
  late_loss_of_pay: 'Late loss of pay',
  loss_of_pay_taken_back: 'Loss of pay taken back',
  adjustments: 'Adjustments',
  statutory: 'Statutory deductions',
  deductions: 'Other deductions',
  recoveries: 'Recoveries',
};

/** One row per pay line, with its section's heading: the product's own order. */
function lineRows(lines: SlipLine[], withHeadings: boolean, ytd: boolean, symbol: boolean): string {
  let last = '';
  return lines
    .map((l) => {
      const heading =
        withHeadings && l.section !== last && SECTION_HEADINGS[l.section]
          ? `<tr class="group"><td colspan="${ytd ? 3 : 2}">${esc(SECTION_HEADINGS[l.section]!)}</td></tr>`
          : '';
      last = l.section;
      return `${heading}<tr><td>${esc(l.label)}</td><td class="n">${money(l.amount, 2, symbol)}</td>${ytd ? `<td class="n y">${money(l.ytd, 2, symbol)}</td>` : ''}</tr>`;
    })
    .join('');
}

const CSS = `
.slip { font-size: 9.5pt; line-height: 1.45; color: #1D1D1F; }
.slip table { border: 0; margin: 0; width: 100%; border-collapse: collapse; }
.slip th, .slip td { border: 0; padding: 4px 0; background: none; text-align: left; vertical-align: top; }
.slip .n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.slip .y { color: #6E6E73; }
.slip h2 { margin: 0 0 4px; font-size: 8pt; letter-spacing: .06em; text-transform: uppercase; color: #6E6E73; font-weight: 600; }
.slip .top { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 12px; }
.slip .top .title { font-size: 15pt; font-weight: 600; letter-spacing: -0.01em; }
.slip .top .period { font-size: 11pt; font-weight: 600; text-align: right; }
.slip .mark { display: inline-block; margin-top: 2px; padding: 1px 8px; border: 1px solid #1D1D1F; border-radius: 10px; font-size: 8pt; font-weight: 600; }
.slip .hero { background: #F5F5F7; border-radius: 10px; padding: 14px 18px; margin-bottom: 14px; break-inside: avoid; }
.slip .hero .label { color: #6E6E73; font-size: 9pt; }
.slip .hero .net { font-size: 26pt; font-weight: 600; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; line-height: 1.15; }
.slip .hero .words { font-size: 9pt; color: #3A3A3C; margin-top: 2px; }
.slip .hero .paid { font-size: 9pt; color: #6E6E73; margin-top: 4px; }
.slip .facts { display: grid; grid-template-columns: 1fr 1fr; column-gap: 28px; margin-bottom: 14px; break-inside: avoid; }
.slip .facts div.f { display: flex; justify-content: space-between; border-bottom: 1px solid #E5E5EA; padding: 3px 0; }
.slip .facts .k { color: #6E6E73; }
.slip .cols { display: grid; grid-template-columns: 1fr 1fr; column-gap: 28px; margin-bottom: 12px; break-inside: avoid; }
.slip .cols .head td, .slip .cols .head th { border-bottom: 1px solid #1D1D1F; font-size: 8pt; color: #6E6E73; padding-bottom: 3px; }
.slip .cols td { border-bottom: 1px solid #E5E5EA; }
.slip .cols tr.group td { border-bottom: 0; padding-top: 7px; font-size: 8pt; text-transform: uppercase; letter-spacing: .05em; color: #6E6E73; }
.slip .cols tr.total td { font-weight: 600; border-bottom: 0; border-top: 1px solid #1D1D1F; padding-top: 6px; }
.slip .apart { margin-bottom: 12px; break-inside: avoid; }
.slip .apart td { border-bottom: 1px solid #E5E5EA; }
.slip .apart .note { color: #6E6E73; font-size: 8.5pt; margin: 0 0 4px; }
.slip .tax { margin-bottom: 12px; break-inside: avoid; }
.slip .tax td { border-bottom: 1px solid #E5E5EA; }
.slip .notes { border-top: 1px solid #C7C7CC; padding-top: 8px; color: #6E6E73; font-size: 8.5pt; }
.slip .notes p { margin: 0 0 3px; }
`;

/** The heading on the slip itself: a payment advice for someone paid after they left (WP-39). */
export function slipHeading(d: Pick<PayslipData, 'afterExit'>): string {
  return d.afterExit ? 'Payment advice' : 'Payslip';
}

/**
 * Added where a layout prints smaller: the rows close up too. At that size Linux Chromium, which the
 * worker runs on, rounds each letter to whole pixels and, with the headings' spacing, prints a gap
 * inside a word ("PAI D"): glyphs are placed exactly and the capitals are spaced less.
 */
const fitStyle = (scale: number) =>
  `<style>.slip{zoom:${scale}}.slip{text-rendering:geometricPrecision}.slip h2,.slip .cols tr.group td{letter-spacing:.02em}.slip th,.slip td{padding-top:2px;padding-bottom:2px}.slip .facts div.f{padding:1px 0}.slip .hero{padding:8px 14px;margin-bottom:8px}.slip .facts,.slip .cols,.slip .apart,.slip .tax{margin-bottom:8px}</style>`;

/** The product's own design: net pay large, earnings and deductions in two columns. */
function standardPayslipBody(d: PayslipData, layout: PayslipLayout, full: FullValues): string {
  const mark = d.afterExit ? null : KIND_WORDS[d.kind];
  const { symbol, sections } = layout;
  const notes = slipNotes(d, layout);
  const factHtml = layout.header
    .flat()
    .map((f) => [f.label, fieldValue(d, f.source, full) || f.empty] as const)
    .filter(([, v]) => v !== '')
    .map(([k, v]) => `<div class="f"><span class="k">${esc(k)}</span><span>${esc(v)}</span></div>`)
    .join('');
  const account = sections.bank ? (full.bank ?? d.bank) : null;
  const paidTo = account
    ? `Paid on ${dayLabel(d.payDate)} to ${esc(account)}`
    : `Pay date ${dayLabel(d.payDate)}`;

  const table = (
    side: 'earnings' | 'deductions',
    heading: string,
    total: { label: string; decimals: 0 | 2 },
    amount: bigint,
    ytdAmount: bigint,
  ) => {
    const rows = layout[side].length
      ? companyRows(
          layout[side],
          d[side],
          side === 'earnings' ? layout.otherEarningsLabel : layout.otherDeductionsLabel,
        )
          .map(
            (r) =>
              `<tr><td>${esc(r.label)}</td><td class="n">${rowAmount(r, r.amount, symbol)}</td>${sections.ytd ? `<td class="n y">${rowAmount(r, r.ytd, symbol)}</td>` : ''}</tr>`,
          )
          .join('')
      : lineRows(d[side], true, sections.ytd, symbol);
    return `<div><table><tr class="head"><th>${esc(heading)}</th><th class="n">${esc(layout.amountHeading)}</th>${sections.ytd ? '<th class="n">Year to date</th>' : ''}</tr>
${rows}<tr class="total"><td>${esc(total.label)}</td><td class="n">${money(amount, total.decimals, symbol)}</td>${sections.ytd ? `<td class="n">${money(ytdAmount, total.decimals, symbol)}</td>` : ''}</tr></table></div>`;
  };

  const words = layout.words.show
    ? `<div class="words">${esc([layout.words.label, inWords(d.totals.net, layout.words.style, layout.net.decimals)].filter(Boolean).join(' '))}</div>`
    : '';
  const leave =
    layout.leave.length && d.days
      ? `<div class="apart"><h2>Leave</h2><table><tr>${layout.leave.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr><tr>${layout.leave
          .map(
            (c) => `<td>${d.leave ? daysText(leaveValue(d.leave, c.types, c.measure)) : ''}</td>`,
          )
          .join('')}</tr></table></div>`
      : '';
  const employer = sections.employer
    ? employerSection(d, lineRows(d.employerLines, false, sections.ytd, symbol))
    : '';
  const fit = layout.scale ? fitStyle(layout.scale) : '';
  return `<style>${CSS}</style>${fit}
<div class="slip">
<div class="top"><div><div class="title">${slipHeading(d)}</div>${mark ? `<span class="mark">${esc(mark)}</span>` : ''}</div>
<div class="period">${esc(monthLabel(d.period.from))}</div></div>
<div class="hero"><div class="label">${esc(layout.net.label)}</div><div class="net">${money(d.totals.net, layout.net.decimals, symbol)}</div>
${words}<div class="paid">${paidTo}</div></div>${notes.underNet}
<div class="facts">${factHtml}</div>
<div class="cols">${table('earnings', layout.earningsHeading, layout.gross, d.totals.gross, d.totals.ytdGross)}
${table('deductions', layout.deductionsHeading, layout.totalDeductions, d.totals.deductions, d.totals.ytdDeductions)}</div>
${leave}${carriedSection(d, symbol)}${employer}${sections.tax ? taxSection(d, symbol) : ''}
${notes.foot}
</div>`;
}

/** The slip's body in the layout in force; `full` holds the identifiers printed in full. */
export function payslipBody(
  d: PayslipData,
  layout: PayslipLayout = DEFAULT_PAYSLIP_LAYOUT,
  full: FullValues = {},
): string {
  return layout.design === 'boxed'
    ? boxedPayslipBody(d, layout, slipTitle(d, layout), full)
    : standardPayslipBody(d, layout, full);
}
