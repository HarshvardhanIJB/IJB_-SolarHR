/* eslint-disable solarhr-design/no-raw-design-values -- the printed payslip has no theme: its colours are paper's (ink, grey, hairline), as in core's own letter layout. */
import { inr } from './money';
import type { PayslipData, SlipLine } from './payslip';

/*
 * The payslip's print layout (the product's own; the company's letterhead is drawn around it by
 * core's layout from the legal entity). Words come from translation-free English here because the
 * paper is a document of record in English at launch; every value is escaped.
 */

const esc = (v: string) =>
  v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'];

export const monthLabel = (iso: string) => {
  const [y, m] = iso.split('-') as [string, string];
  return `${MONTHS[Number(m) - 1]} ${y}`;
};

/**
 * The slip's document title and file name. A slip of released held pay says so in both, so it never
 * reads the same as the person's own slip for that month (a supplementary run for the held month has
 * both). A payment to someone after they left is a payment advice (WP-39).
 */
export const slipTitle = (d: Pick<PayslipData, 'period' | 'releasedFrom' | 'afterExit'>) =>
  `${slipHeading(d)} ${monthLabel(d.period.from)}${d.releasedFrom ? ' (held pay released)' : ''}`;

export const slipFileName = (d: Pick<PayslipData, 'period' | 'releasedFrom' | 'afterExit'>) =>
  `${d.afterExit ? 'payment-advice' : 'payslip'}-${d.period.from.slice(0, 7)}${d.releasedFrom ? '-held-pay' : ''}.pdf`;

export const dayLabel = (iso: string) => {
  const [y, m, d] = iso.split('-') as [string, string, string];
  return `${d} ${SHORT[Number(m) - 1]} ${y}`;
};

const rupee = (paise: bigint) => `₹${inr(paise)}`;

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

const CARRIED_WHY: Record<string, string> = {
  DEDUCTION_CAP:
    'The rest is carried because deductions from a month’s wages are limited to a share of them.',
  NET_PAY_INSUFFICIENT: 'The rest is carried because this month’s pay was not enough.',
  NEGATIVE_NET: 'The rest is carried because deductions were more than the pay.',
};

function rows(lines: SlipLine[], withHeadings: boolean): string {
  let last = '';
  return lines
    .map((l) => {
      const heading =
        withHeadings && l.section !== last && SECTION_HEADINGS[l.section]
          ? `<tr class="group"><td colspan="3">${esc(SECTION_HEADINGS[l.section]!)}</td></tr>`
          : '';
      last = l.section;
      return `${heading}<tr><td>${esc(l.label)}</td><td class="n">${rupee(l.amount)}</td><td class="n y">${rupee(l.ytd)}</td></tr>`;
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

export function payslipBody(d: PayslipData): string {
  const mark = d.afterExit ? null : KIND_WORDS[d.kind];
  const e = d.employee;
  const facts: [string, string | null][] = [
    ['Employee', e.name],
    ['Employee code', e.employeeCode],
    ['Designation', e.title],
    ['Department', e.department],
    ['Grade', e.grade],
    ['Location', e.location],
    ['Date of joining', e.joined ? dayLabel(e.joined) : null],
    ['Left on', d.afterExit ? dayLabel(d.afterExit.exitDate) : null],
    ['PAN', e.pan],
    ['UAN', e.uan],
    ['ESI number', e.esic ?? null],
    ['Days paid', d.days ? `${d.days.payable} of ${d.days.employed}` : null],
    ['Loss of pay days', d.days ? d.days.lossOfPay : null],
  ];
  const factHtml = facts
    .filter(([, v]) => v !== null && v !== '')
    .map(([k, v]) => `<div class="f"><span class="k">${esc(k)}</span><span>${esc(v!)}</span></div>`)
    .join('');
  const paidTo = d.bank
    ? `Paid on ${dayLabel(d.payDate)} to ${esc(d.bank)}`
    : `Pay date ${dayLabel(d.payDate)}`;
  const tax = d.tax
    ? `<div class="tax"><h2>Income tax summary · ${esc(d.tax.taxYear)}</h2><table>
<tr><td>Tax regime applied</td><td class="n">${esc(d.tax.regime === 'new' ? 'New regime' : d.tax.regime === 'old' ? 'Old regime' : d.tax.regime)}</td></tr>
${d.tax.taxableIncome !== null ? `<tr><td>Taxable income for the year</td><td class="n">${rupee(d.tax.taxableIncome)}</td></tr>` : ''}
<tr><td>Tax for the year</td><td class="n">${rupee(d.tax.taxForYear)}</td></tr>
${d.tax.deductedSoFar !== null ? `<tr><td>Tax deducted so far this year</td><td class="n">${rupee(d.tax.deductedSoFar)}</td></tr>` : ''}
<tr><td>Tax deducted this month</td><td class="n">${rupee(d.tax.thisPeriod)}</td></tr></table></div>`
    : '';
  const employer = d.employerLines.length
    ? `<div class="apart"><h2>Paid by the employer</h2><p class="note">These contributions are made by the company on your behalf. They are not part of your pay.</p><table>${rows(d.employerLines, false)}</table></div>`
    : '';
  const carried = d.carried?.length
    ? `<div class="apart"><h2>Carried to a later month</h2><table>${d.carried
        .map(
          (c) =>
            `<tr><td>${esc(c.label)}<br><span class="note">${c.reason === 'NEGATIVE_NET' ? '' : `Taken this month ${rupee(c.taken)}. `}${esc(CARRIED_WHY[c.reason] ?? CARRIED_WHY.NET_PAY_INSUFFICIENT!)}</span></td><td class="n">${rupee(c.carried)}</td></tr>`,
        )
        .join('')}</table></div>`
    : '';
  const notes = [
    d.releasedFrom
      ? `<p>This payslip releases pay that was held from ${esc(monthLabel(d.releasedFrom))}.</p>`
      : '',
    d.earlierPayElsewhere
      ? `<p>Year to date counts the payslips made here: pay of earlier months of this tax year is not in those columns.${d.tax ? ' The income tax summary does include it.' : ''}</p>`
      : '',
    d.afterExit
      ? `<p>You left on ${esc(dayLabel(d.afterExit.exitDate))}. This advice pays what fell due after you left; it has no salary, days or attendance.</p>`
      : '',
    d.unverifiedRules.length
      ? `<p>A rule used in this calculation is not yet verified: ${esc(d.unverifiedRules.join(', '))}. Payroll will correct any difference in a later month.</p>`
      : '',
    `<p>This is a computer-generated ${d.afterExit ? 'payment advice' : 'payslip'}.</p>`,
  ].join('');
  return `<style>${CSS}</style>
<div class="slip">
<div class="top"><div><div class="title">${slipHeading(d)}</div>${mark ? `<span class="mark">${esc(mark)}</span>` : ''}</div>
<div class="period">${esc(monthLabel(d.period.from))}</div></div>
<div class="hero"><div class="label">Net pay</div><div class="net">${rupee(d.totals.net)}</div>
<div class="words">${esc(d.netInWords)}</div><div class="paid">${paidTo}</div></div>
<div class="facts">${factHtml}</div>
<div class="cols"><div><table><tr class="head"><th>Earnings</th><th class="n">This period</th><th class="n">Year to date</th></tr>
${rows(d.earnings, true)}<tr class="total"><td>Gross pay</td><td class="n">${rupee(d.totals.gross)}</td><td class="n">${rupee(d.totals.ytdGross)}</td></tr></table></div>
<div><table><tr class="head"><th>Deductions</th><th class="n">This period</th><th class="n">Year to date</th></tr>
${rows(d.deductions, true)}<tr class="total"><td>Total deductions</td><td class="n">${rupee(d.totals.deductions)}</td><td class="n">${rupee(d.totals.ytdDeductions)}</td></tr></table></div></div>
${carried}${employer}${tax}
<div class="notes">${notes}</div>
</div>`;
}
