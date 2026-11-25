import { renderSVG } from 'uqr';
import { dayFirst, inr, plainRupees } from './money';

/*
 * The body of the printable claim voucher (placed inside core's document layout and rendered to PDF
 * by the worker). The QR carries the claim's reference only: no name, amount or any other data.
 * All text here is a paper form, in English, like the letters of the documents module.
 */

const esc = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const VOUCHER_LAYOUT_VERSION = 1;

export interface VoucherBill {
  lineNo: number;
  date: string;
  category: string;
  vendor: string;
  billNumber: string | null;
  description: string;
  claimed: bigint;
  accepted: bigint | null;
  status: string;
  flagged: boolean;
}

export interface VoucherData {
  serial: string;
  kind: 'regular' | 'emergency';
  status: string;
  claimant: string;
  employeeCode: string | null;
  department: string | null;
  purpose: string;
  submittedOn: string | null;
  bills: VoucherBill[];
  claimed: bigint;
  approved: bigint | null;
  taxable: bigint | null;
  route: string | null;
  paidOn: string | null;
  paidReference: string | null;
  originalsRequired: boolean;
  originalsReceivedOn: string | null;
  originalsReceivedBy: string | null;
  verifiedBy: string | null;
  approvedBy: string | null;
  billsPending: boolean;
}

/** The QR as inline SVG; the text it carries is the reference alone. */
export function referenceQr(reference: string): string {
  return renderSVG(reference, { border: 1, ecc: 'M' });
}

export function claimVoucherBody(data: VoucherData): string {
  const rows = data.bills
    .map(
      (b) => `<tr>
<td>${b.lineNo}</td><td>${dayFirst(b.date)}</td><td>${esc(b.category)}</td>
<td>${esc(b.vendor)}${b.billNumber ? `<br/><small>Bill ${esc(b.billNumber)}</small>` : ''}<br/><small>${esc(b.description)}</small></td>
<td class="num">${inr(b.claimed)}</td>
<td class="num">${b.accepted === null ? '—' : inr(b.accepted)}</td>
<td>${esc(b.status)}${b.flagged ? ' · over limit' : ''}</td></tr>`,
    )
    .join('\n');
  const originals = !data.originalsRequired
    ? 'Originals not required by policy.'
    : data.originalsReceivedOn
      ? `Originals received on ${dayFirst(data.originalsReceivedOn)}${data.originalsReceivedBy ? ` by ${esc(data.originalsReceivedBy)}` : ''}.`
      : 'Originals not yet received: attach the paper bills to this voucher.';
  const paid = data.paidOn
    ? `Paid on ${dayFirst(data.paidOn)} (${data.route === 'salary' ? 'with salary' : 'separately'})${data.paidReference ? `, reference ${esc(data.paidReference)}` : ''}.`
    : 'Not yet paid.';
  return `<style>
.v-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px}
.v-qr{width:96px;height:96px}.v-qr svg{width:96px;height:96px}
.v-meta td{padding:2px 12px 2px 0;font-size:11px}
.v-bills{width:100%;border-collapse:collapse;margin-top:12px;font-size:10.5px}
.v-bills th,.v-bills td{border:1px solid #bbb;padding:4px 6px;text-align:left;vertical-align:top}
.v-bills .num{text-align:right;white-space:nowrap}
.v-sign{display:flex;gap:16px;margin-top:36px}.v-sign div{flex:1;border-top:1px solid #444;padding-top:4px;font-size:10px}
.v-flag{margin-top:8px;font-weight:bold}
</style>
<div class="v-head">
<div>
<h2>Expense claim voucher${data.kind === 'emergency' ? ' (emergency)' : ''}</h2>
<table class="v-meta">
<tr><td>Serial</td><td><b>${esc(data.serial)}</b></td></tr>
<tr><td>Claimant</td><td>${esc(data.claimant)}${data.employeeCode ? ` (${esc(data.employeeCode)})` : ''}</td></tr>
${data.department ? `<tr><td>Department</td><td>${esc(data.department)}</td></tr>` : ''}
<tr><td>Purpose</td><td>${esc(data.purpose)}</td></tr>
<tr><td>Submitted</td><td>${data.submittedOn ? dayFirst(data.submittedOn) : '—'}</td></tr>
<tr><td>Status</td><td>${esc(data.status.replace('_', ' '))}</td></tr>
</table>
</div>
<div class="v-qr">${referenceQr(data.serial)}</div>
</div>
${data.billsPending ? '<p class="v-flag">Bills still to come: this claim stays flagged until they are in and verified.</p>' : ''}
<table class="v-bills">
<thead><tr><th>#</th><th>Date</th><th>Category</th><th>Bill</th><th class="num">Claimed ₹</th><th class="num">Accepted ₹</th><th>Line</th></tr></thead>
<tbody>
${rows}
<tr><td colspan="4"><b>Total</b></td><td class="num"><b>${inr(data.claimed)}</b></td><td class="num"><b>${data.approved === null ? '—' : inr(data.approved)}</b></td><td></td></tr>
</tbody>
</table>
${data.taxable !== null && data.approved !== null ? `<p>Of the amount, ₹${plainRupees(data.taxable)} is taxable when reimbursed.</p>` : ''}
<p>${paid}</p>
<p>${originals}</p>
<div class="v-sign"><div>Claimant</div><div>Verified${data.verifiedBy ? `: ${esc(data.verifiedBy)}` : ''}</div><div>Approved${data.approvedBy ? `: ${esc(data.approvedBy)}` : ''}</div><div>Accounts</div></div>`;
}
