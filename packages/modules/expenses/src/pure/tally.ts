import { plainRupees } from './money';

/*
 * A Tally-importable file (Tally's XML import format) with one voucher per paid claim: the expense
 * ledgers by category are debited, the ledger of the way it was paid is credited. In Tally's
 * convention a debit is a negative amount marked "deemed positive", a credit is positive. A claim
 * paid with salary is a Journal voucher; one paid separately is a Payment voucher.
 */

const escapeXml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

export interface TallyClaimVoucher {
  type: 'Payment' | 'Journal' | 'Receipt';
  number: string;
  /** YYYY-MM-DD */
  date: string;
  narration: string;
  debits: { ledger: string; amount: bigint; costCentre: string | null }[];
  creditLedger: string;
}

export function tallyFile(company: string, vouchers: readonly TallyClaimVoucher[]): string {
  const body = vouchers.map(voucherXml).join('\n');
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
     <SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY>
    </STATICVARIABLES>
   </REQUESTDESC>
   <REQUESTDATA>
${body}
   </REQUESTDATA>
  </IMPORTDATA>
 </BODY>
</ENVELOPE>
`;
}

function voucherXml(v: TallyClaimVoucher): string {
  const total = v.debits.reduce((acc, d) => acc + d.amount, 0n);
  const date = v.date.replace(/-/g, '');
  const debits = v.debits
    .map((d) => {
      const allocation = d.costCentre
        ? `
        <CATEGORYALLOCATIONS.LIST>
         <CATEGORY>Primary Cost Category</CATEGORY>
         <COSTCENTREALLOCATIONS.LIST>
          <NAME>${escapeXml(d.costCentre)}</NAME>
          <AMOUNT>-${plainRupees(d.amount)}</AMOUNT>
         </COSTCENTREALLOCATIONS.LIST>
        </CATEGORYALLOCATIONS.LIST>`
        : '';
      return `       <ALLLEDGERENTRIES.LIST>
        <LEDGERNAME>${escapeXml(d.ledger)}</LEDGERNAME>
        <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
        <AMOUNT>-${plainRupees(d.amount)}</AMOUNT>${allocation}
       </ALLLEDGERENTRIES.LIST>`;
    })
    .join('\n');
  return `    <TALLYMESSAGE xmlns:UDF="TallyUDF">
     <VOUCHER VCHTYPE="${v.type}" ACTION="Create" OBJVIEW="Accounting Voucher View">
      <DATE>${date}</DATE>
      <VOUCHERTYPENAME>${v.type}</VOUCHERTYPENAME>
      <VOUCHERNUMBER>${escapeXml(v.number)}</VOUCHERNUMBER>
      <NARRATION>${escapeXml(v.narration)}</NARRATION>
${debits}
       <ALLLEDGERENTRIES.LIST>
        <LEDGERNAME>${escapeXml(v.creditLedger)}</LEDGERNAME>
        <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
        <AMOUNT>${plainRupees(total)}</AMOUNT>
       </ALLLEDGERENTRIES.LIST>
     </VOUCHER>
    </TALLYMESSAGE>`;
}
