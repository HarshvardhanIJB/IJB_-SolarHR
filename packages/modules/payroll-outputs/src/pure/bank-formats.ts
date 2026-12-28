import type { LayoutDefinition } from './layout';

/*
 * The registry of bank file formats a company can start a layout from (WP-63a). A format is a
 * definition and nothing else: columns and their order, delimited or fixed width, how dates and
 * amounts are written, header and trailer rows with counts and totals, and how the answer file is
 * read. A new bank is a new entry here, or a layout entered on the layouts screen, plus a test.
 *
 * The two below are the product's own generic formats. They are not any bank's specification: no
 * named bank's layout is included, because none was read from a specification the bank publishes.
 */

export interface BankFormat {
  key: string;
  name: string;
  /** Where the layout comes from, in words. */
  source: string;
  definition: LayoutDefinition;
}

const RESPONSE_STATUS = { SUCCESS: 'paid', FAILED: 'failed', RETURNED: 'returned' } as const;

export const GENERIC_DELIMITED: LayoutDefinition = {
  version: 1,
  kind: 'delimited',
  delimiter: ',',
  lineEnding: 'crlf',
  charset: 'ascii',
  dateFormat: 'yyyy-MM-dd',
  amountFormat: 'rupees_2dp',
  uppercase: false,
  columnHeaders: true,
  header: null,
  detail: [
    { field: 'sequence', heading: 'Serial' },
    { field: 'beneficiaryName', heading: 'Beneficiary name', required: true, maxLength: 60 },
    { field: 'accountNumber', heading: 'Account number', required: true, maxLength: 34 },
    { field: 'ifsc', heading: 'IFSC', required: true, maxLength: 11 },
    { field: 'amount', heading: 'Amount', required: true },
    { field: 'reference', heading: 'Payment reference', required: true, maxLength: 20 },
    { field: 'narration', heading: 'Narration', template: 'Salary {month}', maxLength: 30 },
    { field: 'debitAccount', heading: 'Debit account' },
    { field: 'valueDate', heading: 'Value date' },
  ],
  trailer: [{ field: 'literal', literal: 'TOTAL' }, { field: 'count' }, { field: 'total' }],
  splitSameBank: false,
  fileExtension: 'csv',
  response: {
    kind: 'delimited',
    delimiter: ',',
    skipLines: 1,
    skipTrailing: 0,
    columns: [
      { field: 'reference', index: 0 },
      { field: 'status', index: 1 },
      { field: 'reason', index: 2 },
      { field: 'date', index: 3 },
    ],
    dateFormat: 'yyyy-MM-dd',
    amountFormat: 'rupees_2dp',
    statusMap: RESPONSE_STATUS,
  },
};

export const GENERIC_FIXED: LayoutDefinition = {
  version: 1,
  kind: 'fixed',
  lineEnding: 'crlf',
  charset: 'ascii',
  dateFormat: 'ddMMyyyy',
  amountFormat: 'paise',
  uppercase: true,
  columnHeaders: false,
  header: [
    { field: 'literal', literal: 'H', width: 1 },
    { field: 'debitAccount', width: 34, align: 'left' },
    { field: 'valueDate', width: 8 },
    { field: 'count', width: 6, align: 'right', pad: '0' },
    { field: 'total', width: 18, align: 'right', pad: '0' },
  ],
  detail: [
    { field: 'literal', literal: 'D', width: 1 },
    { field: 'sequence', width: 6, align: 'right', pad: '0' },
    { field: 'beneficiaryName', width: 60, required: true },
    { field: 'accountNumber', width: 34, required: true },
    { field: 'ifsc', width: 11, required: true },
    { field: 'amount', width: 15, align: 'right', pad: '0', required: true },
    { field: 'reference', width: 20, required: true },
    { field: 'narration', width: 30, template: 'Salary {month}' },
  ],
  trailer: [
    { field: 'literal', literal: 'T', width: 1 },
    { field: 'count', width: 6, align: 'right', pad: '0' },
    { field: 'total', width: 18, align: 'right', pad: '0' },
  ],
  splitSameBank: false,
  fileExtension: 'txt',
  response: {
    kind: 'fixed',
    skipLines: 0,
    skipTrailing: 0,
    columns: [
      { field: 'reference', start: 0, width: 20 },
      { field: 'status', start: 20, width: 8 },
      { field: 'date', start: 28, width: 8 },
      { field: 'reason', start: 36, width: 40 },
    ],
    dateFormat: 'ddMMyyyy',
    amountFormat: 'paise',
    statusMap: RESPONSE_STATUS,
  },
};

export const BANK_FORMATS: readonly BankFormat[] = [
  {
    key: 'generic_delimited',
    name: 'Generic comma-separated file',
    source: 'The product’s own layout; not any bank’s specification.',
    definition: GENERIC_DELIMITED,
  },
  {
    key: 'generic_fixed',
    name: 'Generic fixed-width file',
    source: 'The product’s own layout; not any bank’s specification.',
    definition: GENERIC_FIXED,
  },
];
