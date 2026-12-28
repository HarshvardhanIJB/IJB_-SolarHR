import { parseRupees, plainRupees } from './money';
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
  /** Names of departments, cost centres and sites by id, for the allocations. */
  costName: CostName;
  /** The voucher type in Tally; the salary journal is a Journal. */
  voucherType?: 'Journal' | 'Payment';
}

export type CostName = (
  departmentId: string | null,
  costCentreId: string | null,
  locationId?: string | null,
) => string | null;

function voucherXml(input: Omit<TallyInput, 'company'>): string {
  const date = input.date.replace(/-/g, '');
  const type = input.voucherType ?? 'Journal';
  const entries = input.journal.lines
    .map((l) => {
      const debit = l.side === 'debit';
      const amount = `${debit ? '-' : ''}${plainRupees(l.amount)}`;
      const cost = input.costName(l.departmentId, l.costCentreId, l.locationId);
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
  return `    <TALLYMESSAGE xmlns:UDF="TallyUDF">
     <VOUCHER VCHTYPE="${type}" ACTION="Create" OBJVIEW="Accounting Voucher View">
      <DATE>${date}</DATE>
      <VOUCHERTYPENAME>${type}</VOUCHERTYPENAME>
      <VOUCHERNUMBER>${escapeXml(input.voucherNumber)}</VOUCHERNUMBER>
      <NARRATION>${escapeXml(input.narration)}</NARRATION>
${entries}
     </VOUCHER>
    </TALLYMESSAGE>`;
}

/** One import file holding these vouchers, in order. */
export function tallyVouchers(
  company: string,
  vouchers: readonly Omit<TallyInput, 'company'>[],
): string {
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
${vouchers.map(voucherXml).join('\n')}
   </REQUESTDATA>
  </IMPORTDATA>
 </BODY>
</ENVELOPE>
`;
}

export function tallyVoucher(input: TallyInput): string {
  return tallyVouchers(input.company, [input]);
}

const unescapeXml = (value: string) =>
  value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

export interface ReadEntry {
  ledger: string;
  side: 'debit' | 'credit';
  amount: bigint;
  cost: string | null;
}
export interface ReadVoucher {
  type: string;
  date: string;
  number: string;
  narration: string;
  entries: ReadEntry[];
}

const tag = (block: string, name: string): string =>
  unescapeXml(new RegExp(`<${name}>([^<]*)</${name}>`).exec(block)?.[1] ?? '');

/**
 * Reads back a file this module wrote (not any Tally export): what the export checks its own file
 * with before storing it, and what the round-trip test compares with the journal.
 */
export function readTallyVouchers(xml: string): ReadVoucher[] {
  return [...xml.matchAll(/<VOUCHER [^>]*>([\s\S]*?)<\/VOUCHER>/g)].map(([, body]) => {
    const raw = tag(body!, 'DATE');
    return {
      type: tag(body!, 'VOUCHERTYPENAME'),
      date: `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`,
      number: tag(body!, 'VOUCHERNUMBER'),
      narration: tag(body!, 'NARRATION'),
      entries: [
        ...body!.matchAll(/<ALLLEDGERENTRIES\.LIST>([\s\S]*?)<\/ALLLEDGERENTRIES\.LIST>/g),
      ].map(([, entry]) => {
        const own = entry!.split('<CATEGORYALLOCATIONS.LIST>')[0]!;
        const amount = parseRupees(tag(own, 'AMOUNT'));
        return {
          ledger: tag(own, 'LEDGERNAME'),
          side: tag(own, 'ISDEEMEDPOSITIVE') === 'Yes' ? 'debit' : 'credit',
          amount: amount < 0n ? -amount : amount,
          cost: tag(entry!, 'NAME') || null,
        };
      }),
    };
  });
}
