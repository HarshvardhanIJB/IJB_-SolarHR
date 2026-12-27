// main's default register (PDF body and spreadsheet), verbatim under the marker, which the default
// layout must draw exactly. When main changes them, refresh in one step from this folder, and never
// edit what is under the marker by hand:
//   f=register.frozen.ts; { sed '/^\/\/ FROZEN BELOW/q' $f; git show origin/main:packages/modules/payroll-outputs/src/register.ts \
//     | awk '/^const STATE_WORDS/{on=1} /^\/\*\* Stores a generated/{exit} on'; } > $f.new && mv $f.new $f
import type { ScopedSession } from '@solarhr/core';
import {
  exportToBuffer,
  type CellValue,
  type ColumnDef,
  type ImportSpec,
} from '@solarhr/core/excel';
import { dayLabel, inr, monthLabel, type RegisterState } from './pure';
import type { RegisterView } from './register';

// FROZEN BELOW
const STATE_WORDS: Record<RegisterState, string> = {
  paid: 'Paid',
  held: 'Held',
  released: 'Released',
};

/** The Excel register, through core's kit: one sheet, a row per person, a total row and department rows. */
export async function registerWorkbook(
  s: ScopedSession,
  view: RegisterView,
): Promise<{ bytes: Buffer; rows: number }> {
  const money = (header: string, key: string): ColumnDef => ({
    key,
    header,
    type: 'money',
    example: 0,
  });
  const text = (header: string, key: string): ColumnDef => ({
    key,
    header,
    type: 'text',
    example: '',
    allowFormulaChars: true,
  });
  const taken = new Set<string>();
  const columns: ColumnDef[] = [
    text('Employee code', 'code'),
    text('Name', 'name'),
    text('Department', 'department'),
    text('Cost centre', 'costCentre'),
    text('State', 'state'),
    text('Days employed', 'employed'),
    text('Days paid', 'payable'),
    text('Loss of pay days', 'lop'),
    ...view.columns.map((c, i) => {
      let header = c.label;
      if (taken.has(header.toLowerCase())) header = `${header} (${c.key})`;
      taken.add(header.toLowerCase());
      return money(header, `c${i}`);
    }),
    money('Gross pay', 'gross'),
    money('Total deductions', 'deductions'),
    money('Net pay', 'net'),
    money('Employer contributions', 'employer'),
    money('Paid by this run', 'payNet'),
    text('Payment reference', 'reference'),
    text('Payment status', 'payment'),
  ];
  const keyOf = new Map(view.columns.map((c, i) => [c.key, `c${i}`]));
  const asRow = (r: {
    code?: string | null;
    name: string;
    department?: string | null;
    costCentre?: string | null;
    state?: string;
    employed?: string | null;
    payable?: string | null;
    lop?: string | null;
    amounts: Record<string, string>;
    gross: string;
    deductions: string;
    net: string;
    employer: string;
    payNet: string;
    reference?: string | null;
    payment?: string | null;
  }) => {
    const row: Record<string, CellValue> = {
      code: r.code ?? '',
      name: r.name,
      department: r.department ?? '',
      costCentre: r.costCentre ?? '',
      state: r.state ?? '',
      employed: r.employed ?? '',
      payable: r.payable ?? '',
      lop: r.lop ?? '',
      gross: BigInt(r.gross),
      deductions: BigInt(r.deductions),
      net: BigInt(r.net),
      employer: BigInt(r.employer),
      payNet: BigInt(r.payNet),
      reference: r.reference ?? '',
      payment: r.payment ?? '',
    };
    for (const [key, amount] of Object.entries(r.amounts)) row[keyOf.get(key)!] = BigInt(amount);
    return row;
  };
  const rows = view.rows.map((r) =>
    asRow({
      ...r,
      state: STATE_WORDS[r.state],
      employed: r.employedDays,
      payable: r.payableDays,
      lop: r.lopDays,
      employer: r.employerContributions,
    }),
  );
  rows.push(
    asRow({
      name: 'Total',
      amounts: view.totals.byColumn,
      gross: view.totals.gross,
      deductions: view.totals.deductions,
      net: view.totals.net,
      employer: view.totals.employerContributions,
      payNet: view.totals.payNet,
    }),
  );
  const spec: ImportSpec = {
    key: 'payroll.register',
    version: 1,
    title: `Salary register ${monthLabel(view.run.periodFrom)}`,
    sheetName: 'Register',
    columns,
    permissions: { import: 'payroll.register.read', export: 'payroll.register.read' },
    commit: async () => undefined,
    exportRows: async () => rows,
  };
  const { bytes } = await exportToBuffer(spec, { s, now: new Date() }, { reveal: true });
  return { bytes, rows: rows.length };
}

const esc = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const rupee = (text: string) => `₹${inr(BigInt(text))}`;

export function registerHtml(view: RegisterView): string {
  const a = view.run.actors;
  const header = `<h1>Salary register · ${esc(monthLabel(view.run.periodFrom))}${view.run.kind !== 'regular' ? ` · ${esc(view.run.kind.replace('_', '-'))}` : ''}</h1>
<p>${esc(view.run.groupName)} · pay date ${esc(dayLabel(view.run.payDate))}<br>
Prepared by ${esc(a.preparedBy ?? '-')} · verified by ${esc(a.verifiedBy ?? '-')} · approved by ${esc(a.approvedBy ?? '-')} · locked by ${esc(a.lockedBy ?? '-')}${view.run.lockedAt ? ` on ${esc(dayLabel(view.run.lockedAt.slice(0, 10)))}` : ''}</p>`;
  const body = view.rows
    .map(
      (r) =>
        `<tr><td>${esc(r.code ?? '')}</td><td>${esc(r.name)}</td><td>${esc(r.department ?? '')}</td><td class="amount right">${esc(r.payableDays ?? '')}</td><td class="amount right">${rupee(r.gross)}</td><td class="amount right">${rupee(r.deductions)}</td><td class="amount right">${rupee(r.net)}</td><td>${esc(STATE_WORDS[r.state])}</td></tr>`,
    )
    .join('');
  const dept = view.byDepartment
    .map(
      (d) =>
        `<tr><td>${esc(d.name || 'No department')}</td><td class="amount right">${d.headcount}</td><td class="amount right">${rupee(d.gross)}</td><td class="amount right">${rupee(d.deductions)}</td><td class="amount right">${rupee(d.net)}</td></tr>`,
    )
    .join('');
  return `<style>.reg{font-size:8pt} .reg table{margin:0 0 10px} .reg th,.reg td{padding:3px 5px}</style><div class="reg">${header}
<table><tr><th>Code</th><th>Name</th><th>Department</th><th class="right">Days paid</th><th class="right">Gross</th><th class="right">Deductions</th><th class="right">Net</th><th>State</th></tr>${body}
<tr><th colspan="4">Total</th><th class="amount right">${rupee(view.totals.gross)}</th><th class="amount right">${rupee(view.totals.deductions)}</th><th class="amount right">${rupee(view.totals.net)}</th><th></th></tr></table>
<h2>By department</h2><table><tr><th>Department</th><th class="right">People</th><th class="right">Gross</th><th class="right">Deductions</th><th class="right">Net</th></tr>${dept}</table></div>`;
}
