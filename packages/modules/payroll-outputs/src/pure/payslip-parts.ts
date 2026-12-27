import {
  daysInMonth,
  daysText,
  escapeText as esc,
  groupLines,
  money,
  titledName,
  type FullIdentifier,
  type GroupedRow,
  type LineRow,
  type PayslipField,
  type PayslipLayout,
} from './layout-model';
import { sum } from './money';
import type { PayslipData, SlipLine } from './payslip';

/*
 * The pieces both payslip designs share: the words for dates, what each header field prints, which
 * slip lines each of the company's rows takes, and the sections a layout can switch on or off.
 */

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

export const dayLabel = (iso: string) => {
  const [y, m, d] = iso.split('-') as [string, string, string];
  return `${d} ${SHORT[Number(m) - 1]} ${y}`;
};

/** Identifiers printed in full on this paper only; what is absent prints masked, as stored. */
export type FullValues = Partial<Record<FullIdentifier, string>>;

/** What a header field prints; null or empty when there is nothing to print. */
export function fieldValue(d: PayslipData, source: PayslipField, full: FullValues): string | null {
  const e = d.employee;
  const f = d.facts;
  const whole = (n: number | null | undefined) => (n === null || n === undefined ? null : `${n}`);
  const days = (n: number | null | undefined) =>
    n === null || n === undefined ? null : daysText(n);
  const values: Record<PayslipField, () => string | null> = {
    name: () => e.name,
    titledName: () => titledName(e.name, f?.title),
    employer: () => d.employer.legalName,
    employeeCode: () => e.employeeCode,
    designation: () => e.title,
    department: () => e.department,
    grade: () => e.grade,
    location: () => e.location,
    joiningDate: () => (e.joined ? dayLabel(e.joined) : null),
    exitDate: () => (d.afterExit ? dayLabel(d.afterExit.exitDate) : null),
    payDate: () => dayLabel(d.payDate),
    period: () => monthLabel(d.period.from),
    pan: () => full.pan ?? e.pan,
    uan: () => full.uan ?? e.uan,
    esic: () => full.esic ?? e.esic ?? null,
    bankAccount: () => full.bank ?? d.bank,
    daysInMonth: () => (d.days ? `${daysInMonth(d.period.from)}` : null),
    employedDays: () => d.days?.employed ?? null,
    paidDays: () => d.days?.payable ?? null,
    paidOfEmployed: () => (d.days ? `${d.days.payable} of ${d.days.employed}` : null),
    lopDays: () => d.days?.lossOfPay ?? null,
    presentDays: () => (d.days ? days(f?.presentMilli) : null),
    arrearDays: () => (d.days ? days(f?.arrearMilli) : null),
    weeklyOffs: () => (d.days ? whole(f?.weeklyOffs) : null),
    holidays: () => (d.days ? whole(f?.holidays) : null),
  };
  return values[source]();
}

/** The code a slip line was made from (adjustments carry their column in front of it). */
export const slipCode = (line: Pick<SlipLine, 'key'>) => {
  const at = line.key.indexOf('|');
  return at === -1 ? line.key : line.key.slice(at + 1);
};

export interface SlipRowTotal {
  label: string;
  amount: bigint;
  ytd: bigint;
  decimals: 0 | 2;
  empty: 'zero' | 'blank';
}

/** The company's rows with their amounts. */
export function companyRows(
  rows: readonly LineRow[],
  lines: readonly SlipLine[],
  otherLabel: string,
): SlipRowTotal[] {
  return groupLines(rows, lines, slipCode, otherLabel).map((r: GroupedRow<SlipLine>) => ({
    label: r.label,
    amount: sum(r.items.map((l) => l.amount)),
    ytd: sum(r.items.map((l) => l.ytd)),
    decimals: r.decimals,
    empty: r.empty,
  }));
}

/** A row's amount as printed: nothing paid this month prints as zero or stays blank. */
export function rowAmount(
  row: Pick<SlipRowTotal, 'decimals' | 'empty'>,
  amount: bigint,
  symbol: boolean,
): string {
  if (amount === 0n && row.empty === 'blank') return '';
  return money(amount, row.decimals, symbol);
}

const CARRIED_WHY: Record<string, string> = {
  DEDUCTION_CAP:
    'The rest is carried because deductions from a month’s wages are limited to a share of them.',
  NET_PAY_INSUFFICIENT: 'The rest is carried because this month’s pay was not enough.',
  NEGATIVE_NET: 'The rest is carried because deductions were more than the pay.',
};

/** Deductions only partly taken. Always printed when there is one: the paper must say it. */
export function carriedSection(d: PayslipData, symbol: boolean): string {
  return d.carried?.length
    ? `<div class="apart"><h2>Carried to a later month</h2><table>${d.carried
        .map(
          (c) =>
            `<tr><td>${esc(c.label)}<br><span class="note">${c.reason === 'NEGATIVE_NET' ? '' : `Taken this month ${money(c.taken, 2, symbol)}. `}${esc(CARRIED_WHY[c.reason] ?? CARRIED_WHY.NET_PAY_INSUFFICIENT!)}</span></td><td class="n">${money(c.carried, 2, symbol)}</td></tr>`,
        )
        .join('')}</table></div>`
    : '';
}

export function employerSection(d: PayslipData, rows: string): string {
  return d.employerLines.length
    ? `<div class="apart"><h2>Paid by the employer</h2><p class="note">These contributions are made by the company on your behalf. They are not part of your pay.</p><table>${rows}</table></div>`
    : '';
}

export function taxSection(d: PayslipData, symbol: boolean): string {
  const rupee = (paise: bigint) => money(paise, 2, symbol);
  return d.tax
    ? `<div class="tax"><h2>Income tax summary · ${esc(d.tax.taxYear)}</h2><table>
<tr><td>Tax regime applied</td><td class="n">${esc(d.tax.regime === 'new' ? 'New regime' : d.tax.regime === 'old' ? 'Old regime' : d.tax.regime)}</td></tr>
${d.tax.taxableIncome !== null ? `<tr><td>Taxable income for the year</td><td class="n">${rupee(d.tax.taxableIncome)}</td></tr>` : ''}
<tr><td>Tax for the year</td><td class="n">${rupee(d.tax.taxForYear)}</td></tr>
${d.tax.deductedSoFar !== null ? `<tr><td>Tax deducted so far this year</td><td class="n">${rupee(d.tax.deductedSoFar)}</td></tr>` : ''}
<tr><td>Tax deducted this month</td><td class="n">${rupee(d.tax.thisPeriod)}</td></tr></table></div>`
    : '';
}

/** The note about rules not yet verified: each named, or how many there are. */
export function rulesHtml(d: PayslipData, form: 'list' | 'count'): string {
  const n = d.unverifiedRules.length;
  if (!n) return '';
  const said =
    form === 'list'
      ? `A rule used in this calculation is not yet verified: ${esc(d.unverifiedRules.join(', '))}.`
      : `${n === 1 ? '1 rule used in this calculation is' : `${n} rules used in this calculation are`} not yet verified.`;
  return `<p>${said} Payroll will correct any difference in a later month.</p>`;
}

/** What a slip must say where it applies: why it is unusual, and what is not yet verified. */
function mustSay(d: PayslipData, rules: 'list' | 'count' | null, ytd: boolean): string {
  return [
    d.releasedFrom
      ? `<p>This payslip releases pay that was held from ${esc(monthLabel(d.releasedFrom))}.</p>`
      : '',
    // Said where the year-to-date columns are printed: they begin with the payslips made here.
    ytd && d.earlierPayElsewhere
      ? `<p>Year to date counts the payslips made here: pay of earlier months of this tax year is not in those columns.${d.tax ? ' The income tax summary does include it.' : ''}</p>`
      : '',
    d.afterExit
      ? `<p>You left on ${esc(dayLabel(d.afterExit.exitDate))}. This advice pays what fell due after you left; it has no salary, days or attendance.</p>`
      : '',
    rules ? rulesHtml(d, rules) : '',
  ].join('');
}

export function notesHtml(d: PayslipData, rules: 'list' | 'count' | null, ytd = true): string {
  return `${mustSay(d, rules, ytd)}<p>This is a computer-generated ${d.afterExit ? 'payment advice' : 'payslip'}.</p>`;
}

/**
 * The notes a layout prints: under the net pay, and at the foot of the slip. A layout places them
 * and may switch off the closing line, but what applies to a slip cannot be removed.
 */
export function slipNotes(
  d: PayslipData,
  layout: Pick<PayslipLayout, 'sections' | 'rulesNote'>,
): { underNet: string; foot: string } {
  const under = layout.rulesNote?.at === 'under_net';
  const form = layout.rulesNote?.as ?? 'list';
  const among = under ? null : form;
  const said = layout.sections.notes
    ? notesHtml(d, among, layout.sections.ytd)
    : mustSay(d, among, layout.sections.ytd);
  const rules = under ? rulesHtml(d, form) : '';
  return {
    underNet: rules ? `<div class="notes">${rules}</div>` : '',
    foot: said ? `<div class="notes">${said}</div>` : '',
  };
}
