/* eslint-disable solarhr-design/no-raw-design-values -- the printed statement has no theme: its colours are paper's (ink, grey, hairline), as in core's letter layout and the payslip. */
/*
 * The full and final settlement statement's print layout (the letterhead is drawn around it by
 * core's layout). English at launch, like the payslip: a document of record. Every value escaped.
 */

export const STATEMENT_LAYOUT_VERSION = 1;

export interface StatementLine {
  label: string;
  amount: bigint;
  /** The pay line's code, for a company's rows. */
  code?: string;
}

/** What a company's sheet may print that the product's own statement does not. */
export interface StatementSheetFacts {
  employer: string;
  address: string | null;
  designation: string | null;
  department: string | null;
  location: string | null;
  /** The person's title, when one is held. */
  title: string | null;
  /** The final pay period as the settlement worked it: days of it employed, and days paid. */
  finalDaysMilli: number | null;
  paidDaysMilli: number | null;
  /** Balance on the last working day by leave type code, in thousandths of a day. */
  leave: { code: string; milli: number }[];
  noticeRecovery: bigint;
  /** Identifiers as masked on the person's record, and the bank account masked. */
  pan: string | null;
  uan: string | null;
  esic: string | null;
  bankAccount: string | null;
}

export interface StatementData {
  reference: string;
  name: string;
  employeeCode: string | null;
  joiningDate: string;
  lastWorkingDay: string;
  reason: string;
  service: string;
  notice: string;
  earnings: StatementLine[];
  deductions: StatementLine[];
  held: StatementLine[];
  gross: bigint;
  totalDeductions: bigint;
  paidNow: bigint;
  payable: bigint;
  recoverable: bigint;
  net: bigint;
  paidOn: string | null;
  notes: string[];
  sheet?: StatementSheetFacts;
}

const esc = (v: string) =>
  v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dayLabel = (iso: string) => {
  const [y, m, d] = iso.split('-') as [string, string, string];
  return `${d} ${SHORT[Number(m) - 1]} ${y}`;
};

function group(digits: string): string {
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  return rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
}
export function rupees(paise: bigint): string {
  const neg = paise < 0n;
  const a = neg ? -paise : paise;
  return `${neg ? '−' : ''}₹${group((a / 100n).toString())}.${String(a % 100n).padStart(2, '0')}`;
}

const rows = (list: StatementLine[]) =>
  list
    .map((l) => `<tr><td>${esc(l.label)}</td><td class="n">${rupees(l.amount)}</td></tr>`)
    .join('');

export function statementBody(d: StatementData): string {
  const facts: [string, string][] = [
    ['Employee', `${d.name}${d.employeeCode ? ` (${d.employeeCode})` : ''}`],
    ['Joined', dayLabel(d.joiningDate)],
    ['Last working day', dayLabel(d.lastWorkingDay)],
    ['Reason', d.reason],
    ['Service', d.service],
    ['Notice', d.notice],
    ['Reference', d.reference],
  ];
  if (d.paidOn) facts.push(['Paid on', dayLabel(d.paidOn)]);
  return `<style>
.fnf h1{font-size:15pt;margin:0 0 6mm}
.fnf table{width:100%;border-collapse:collapse;margin:0 0 5mm;font-size:9.5pt}
.fnf th{text-align:left;font-weight:600;border-bottom:1px solid #222;padding:1.5mm 0}
.fnf td{padding:1.2mm 0;border-bottom:1px solid #ddd}
.fnf td.n,.fnf th.n{text-align:right;font-variant-numeric:tabular-nums}
.fnf .facts td:first-child{color:#555;width:40%}
.fnf .total td{font-weight:600;border-bottom:1px solid #222}
.fnf .note{color:#555;font-size:8.5pt}
</style>
<section class="fnf">
<h1>Full and final settlement</h1>
<table class="facts">${facts.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
<table><tr><th>Earnings</th><th class="n">Amount</th></tr>${rows(d.earnings)}
<tr class="total"><td>Gross</td><td class="n">${rupees(d.gross)}</td></tr></table>
<table><tr><th>Deductions and recoveries</th><th class="n">Amount</th></tr>${rows(d.deductions)}
<tr class="total"><td>Total deductions</td><td class="n">${rupees(d.totalDeductions)}</td></tr></table>
${d.held.length ? `<table><tr><th>Pay held earlier, paid now</th><th class="n">Amount</th></tr>${rows(d.held)}</table>` : ''}
<table>
<tr><td>Net pay of the final month</td><td class="n">${rupees(d.paidNow)}</td></tr>
<tr><td>Paid to you by payroll (with any held pay)</td><td class="n">${rupees(d.payable)}</td></tr>
${d.recoverable > 0n ? `<tr><td>Due from you separately (not deducted)</td><td class="n">${rupees(d.recoverable)}</td></tr>` : ''}
<tr class="total"><td>${d.net < 0n ? 'Net position: you owe' : 'Net position'}</td><td class="n">${rupees(d.net < 0n ? -d.net : d.net)}</td></tr>
</table>
${d.notes.map((n) => `<p class="note">${esc(n)}</p>`).join('')}
</section>`;
}
