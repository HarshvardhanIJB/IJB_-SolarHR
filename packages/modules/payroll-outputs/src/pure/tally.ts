import { plainRupees } from './money';
import type { Journal } from './journal';

/*
 * A Tally-importable voucher file (Tally's XML import format) for one journal voucher. In Tally's
 * convention a debit is a negative amount marked "deemed positive", a credit is positive. Text is
 * escaped; the cost allocation names come from the department and cost centre of the line.
 */

const escapeXml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

export interface TallyInput {
  journal: Journal;
  /** The company name in Tally that receives the voucher. */
  company: string;
  voucherNumber: string;
  /** Voucher date, YYYY-MM-DD. */
  date: string;
  narration: string;
  /** Names of departments and cost centres by id, for the allocations. */
  costName: (departmentId: string | null, costCentreId: string | null) => string | null;
}

export function tallyVoucher(input: TallyInput): string {
  const date = input.date.replace(/-/g, '');
  const entries = input.journal.lines
    .map((l) => {
      const debit = l.side === 'debit';
      const amount = `${debit ? '-' : ''}${plainRupees(l.amount)}`;
      const cost = input.costName(l.departmentId, l.costCentreId);
      const allocation = cost
        ? `
        <CATEGORYALLOCATIONS.LIST>
         <CATEGORY>Primary Cost Category</CATEGORY>
         <COSTCENTREALLOCATIONS.LIST>
          <NAME>${escapeXml(cost)}</NAME>
          <AMOUNT>${amount}</AMOUNT>
         </COSTCENTREALLOCATIONS.LIST>
        </CATEGORYALLOCATIONS.LIST>`
        : '';
      return `       <ALLLEDGERENTRIES.LIST>
        <LEDGERNAME>${escapeXml(l.ledger)}</LEDGERNAME>
        <ISDEEMEDPOSITIVE>${debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>
        <AMOUNT>${amount}</AMOUNT>${allocation}
       </ALLLEDGERENTRIES.LIST>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
 <HEADER>
  <TALLYREQUEST>Import Data</TALLYREQUEST>
 </HEADER>
 <BODY>
  <IMPORTDATA>
   <REQUESTDESC>
    <REPORTNAME>Vouchers</REPORTNAME>
    <STATICVARIABLES>
     <SVCURRENTCOMPANY>${escapeXml(input.company)}</SVCURRENTCOMPANY>
    </STATICVARIABLES>
   </REQUESTDESC>
   <REQUESTDATA>
    <TALLYMESSAGE xmlns:UDF="TallyUDF">
     <VOUCHER VCHTYPE="Journal" ACTION="Create" OBJVIEW="Accounting Voucher View">
      <DATE>${date}</DATE>
      <VOUCHERTYPENAME>Journal</VOUCHERTYPENAME>
      <VOUCHERNUMBER>${escapeXml(input.voucherNumber)}</VOUCHERNUMBER>
      <NARRATION>${escapeXml(input.narration)}</NARRATION>
${entries}
     </VOUCHER>
    </TALLYMESSAGE>
   </REQUESTDATA>
  </IMPORTDATA>
 </BODY>
</ENVELOPE>
`;
}
