/* eslint-disable solarhr-design/no-raw-design-values -- the printed statement has no theme: its colours are ink and hairline, as in core's letter layout and the payslip. */
import {
  daysText,
  escapeText as esc,
  groupLines,
  inWords,
  money,
  titledName,
  type FullValues,
  type LineRow,
  type SettlementField,
  type SettlementLayout,
} from '@solarhr/module-payroll-outputs/pure';
import { dayLabel, statementBody, type StatementData, type StatementLine } from './statement';

/*
 * A company's own settlement sheet: a box of the person's details, one table of earnings and
 * deductions with their totals, the net, its words and the signature blocks. Every line the product
 * computes is in a row (the "other" one if no row names it), and pay held, the amount due from the
 * person and the net position are printed under the table whenever there is one.
 */

const CSS = `
.fs { font-size: 9.5pt; line-height: 1.4; color: #000; }
.fs h1 { text-align: center; font-size: 12.5pt; margin: 0 0 8px; }
.fs table { width: 100%; border-collapse: collapse; margin: 0 0 10px; }
.fs th, .fs td { border: 1px solid #333; padding: 3px 6px; text-align: left; vertical-align: top; background: none; font-weight: 400; }
.fs th, .fs tr.total td, .fs tr.net td { font-weight: 700; }
.fs .n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.fs tr { break-inside: avoid; }
.fs .note { font-size: 8.5pt; margin: 0 0 4px; }
.fs .signatures { display: flex; justify-content: space-between; gap: 18px; margin-top: 48px; break-inside: avoid; }
.fs .signatures div { border-top: 1px solid #333; padding-top: 4px; min-width: 130px; }
`;

function value(
  d: StatementData,
  source: SettlementField,
  layout: SettlementLayout,
  full: FullValues,
): string | null {
  const f = d.sheet;
  const symbol = layout.symbol;
  const values: Record<SettlementField, () => string | null> = {
    name: () => d.name,
    titledName: () => titledName(d.name, f?.title),
    employer: () => f?.employer ?? null,
    address: () => f?.address ?? null,
    employeeCode: () => d.employeeCode,
    designation: () => f?.designation ?? null,
    department: () => f?.department ?? null,
    location: () => f?.location ?? null,
    joiningDate: () => dayLabel(d.joiningDate),
    leavingDate: () => dayLabel(d.lastWorkingDay),
    reason: () => d.reason,
    service: () => d.service,
    notice: () => d.notice,
    noticeRecovery: () => (f ? money(f.noticeRecovery, layout.gross.decimals, symbol) : null),
    finalPeriodDays: () => (f?.finalDaysMilli == null ? null : daysText(f.finalDaysMilli)),
    paidDays: () => (f?.paidDaysMilli == null ? null : daysText(f.paidDaysMilli)),
    leaveBalance: () => {
      const wanted = layout.leaveTypes;
      const rows = f?.leave.filter((l) => !wanted.length || wanted.includes(l.code)) ?? [];
      return f ? daysText(rows.reduce((sum, l) => sum + l.milli, 0)) : null;
    },
    reference: () => d.reference,
    paidOn: () => (d.paidOn ? dayLabel(d.paidOn) : null),
    pan: () => full.pan ?? f?.pan ?? null,
    uan: () => full.uan ?? f?.uan ?? null,
    esic: () => full.esic ?? f?.esic ?? null,
    bankAccount: () => full.bank ?? f?.bankAccount ?? null,
  };
  return values[source]();
}

interface Row {
  label: string;
  amount: bigint;
  decimals: 0 | 2;
  empty: 'zero' | 'blank';
}

function rowsOf(rows: readonly LineRow[], lines: readonly StatementLine[], other: string): Row[] {
  if (!rows.length)
    return lines.map((l) => ({ label: l.label, amount: l.amount, decimals: 2, empty: 'zero' }));
  return groupLines(rows, lines, (l) => l.code ?? '', other).map((r) => ({
    label: r.label,
    amount: r.items.reduce((sum, l) => sum + l.amount, 0n),
    decimals: r.decimals,
    empty: r.empty,
  }));
}

export function statementSheetBody(
  d: StatementData,
  layout: SettlementLayout,
  full: FullValues = {},
): string {
  const symbol = layout.symbol;
  const header = layout.header
    .map((row) => {
      const cells = row.map((f) => ({
        label: f.label,
        value: value(d, f.source, layout, full) || f.empty,
      }));
      return cells.length === 1
        ? `<tr><td>${esc(cells[0]!.label)}</td><td colspan="3">${esc(cells[0]!.value)}</td></tr>`
        : `<tr>${cells.map((c) => `<td>${esc(c.label)}</td><td>${esc(c.value)}</td>`).join('')}</tr>`;
    })
    .join('');

  const earnings = rowsOf(layout.earnings, d.earnings, layout.otherEarningsLabel);
  const deductions = rowsOf(layout.deductions, d.deductions, layout.otherDeductionsLabel);
  const cell = (row: Row | undefined) =>
    row
      ? `<td>${esc(row.label)}</td><td class="n">${row.amount === 0n && row.empty === 'blank' ? '' : money(row.amount, row.decimals, symbol)}</td>`
      : '<td></td><td class="n"></td>';
  const pairs = Array.from(
    { length: Math.max(earnings.length, deductions.length) },
    (_, i) => `<tr>${cell(earnings[i])}${cell(deductions[i])}</tr>`,
  ).join('');

  const figure = (t: { decimals: 0 | 2 }, amount: bigint) => money(amount, t.decimals, symbol);
  // Net of the table: gross less deductions. Held pay and what is due separately follow below.
  const net = d.gross - d.totalDeductions;
  const words = layout.words.show
    ? `<tr><td colspan="4">${esc([layout.words.label, inWords(net, layout.words.style, layout.net.decimals)].filter(Boolean).join(' '))}</td></tr>`
    : '';

  // What payroll pays now is printed whenever the table's net is not that amount: held pay paid
  // with it, and anything the person still owes, are named beside it.
  const line = (label: string, amount: bigint, strong = false) =>
    `<tr${strong ? ' class="total"' : ''}><td>${esc(label)}</td><td class="n">${figure(layout.net, amount)}</td></tr>`;
  const owes = d.recoverable > 0n;
  const position =
    d.held.length > 0 || owes || d.payable !== net
      ? `<table>${d.held.map((h) => line(`${layout.heldLabel}: ${h.label}`, h.amount)).join('')}${line(layout.paidLabel, d.payable, true)}${
          owes
            ? `${line(layout.recoverableLabel, d.recoverable)}${line(d.net < 0n ? 'Net position: you owe' : 'Net position', d.net < 0n ? -d.net : d.net, true)}`
            : ''
        }</table>`
      : '';
  const notes = layout.notes ? d.notes.map((n) => `<p class="note">${esc(n)}</p>`).join('') : '';
  const signatures = layout.signatures.length
    ? `<div class="signatures">${layout.signatures.map((s) => `<div>${esc(s)}</div>`).join('')}</div>`
    : '';

  return `<style>${CSS}</style>
<div class="fs">
<h1>${esc(layout.title)}</h1>
${header ? `<table class="head">${header}</table>` : ''}
<table class="pay"><tr><th>${esc(layout.earningsHeading)}</th><th class="n">${esc(layout.amountHeading)}</th><th>${esc(layout.deductionsHeading)}</th><th class="n">${esc(layout.amountHeading)}</th></tr>
${pairs}
<tr class="total"><td>${esc(layout.gross.label)}</td><td class="n">${figure(layout.gross, d.gross)}</td><td>${esc(layout.totalDeductions.label)}</td><td class="n">${figure(layout.totalDeductions, d.totalDeductions)}</td></tr>
<tr class="net"><td colspan="3">${esc(layout.net.label)}</td><td class="n">${figure(layout.net, net)}</td></tr>
${words}</table>
${position}${notes}${signatures}
</div>`;
}

/** The statement's body in the layout in force: the product's own unless a company set a sheet. */
export function statementDocumentBody(
  d: StatementData,
  layout: SettlementLayout,
  full: FullValues = {},
): string {
  return layout.design === 'sheet' ? statementSheetBody(d, layout, full) : statementBody(d);
}

/** An invented person's settlement, for the layout screen's preview and for tests. */
export function sampleStatement(employer = 'Sample Works Private Limited'): StatementData {
  const line = (code: string, label: string, rupees: number) => ({
    code,
    label,
    amount: BigInt(rupees) * 100n,
  });
  const earnings = [
    line('earning.basic', 'Basic', 18_000),
    line('oneoff.src.settlement.encash_el_t', 'Leave encashment: Earned leave, 12 days', 7_200),
    line('oneoff.src.settlement.gratuity_x', 'Gratuity: 5 years (exempt)', 51_923),
    line('earning.travel_reimbursement', 'Travel reimbursement', 900),
  ];
  const deductions = [
    line('pf.employee', 'PF (employee)', 1_800),
    line('pt.employee', 'Professional tax', 200),
    line('recovery.src.settlement.notice_recovery', 'Notice not served: 10 days', 6_000),
    line('recovery.src.settlement.rec_laptop', 'Recovery: laptop', 2_500),
  ];
  const sum = (list: { amount: bigint }[]) => list.reduce((s, l) => s + l.amount, 0n);
  const gross = sum(earnings);
  const totalDeductions = sum(deductions);
  return {
    reference: 'FNF-2026-001',
    name: 'Sample Person',
    employeeCode: 'S001',
    joiningDate: '2021-04-01',
    lastWorkingDay: '2026-10-18',
    reason: 'Resignation',
    service: '5 years 6 months 18 days',
    notice: '20 of 30 days served',
    earnings,
    deductions,
    held: [],
    gross,
    totalDeductions,
    paidNow: gross - totalDeductions,
    payable: gross - totalDeductions,
    recoverable: 0n,
    net: gross - totalDeductions,
    paidOn: null,
    notes: [],
    sheet: {
      employer,
      address: '12 Sample Street, Pune 411001',
      designation: 'Site Engineer',
      department: 'Projects',
      location: 'Pune',
      title: null,
      finalDaysMilli: 18_000,
      paidDaysMilli: 14_000,
      leave: [{ code: 'EL', milli: 12_000 }],
      noticeRecovery: 600_000n,
      pan: 'XXXXXX123X',
      uan: 'XXXXXXXX4321',
      esic: null,
      bankAccount: 'Sample Bank ••••0101',
    },
  };
}
