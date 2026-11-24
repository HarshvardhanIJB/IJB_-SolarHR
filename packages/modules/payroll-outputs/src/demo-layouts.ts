import type { LayoutDefinition } from './pure/layout';

/*
 * Two INVENTED demo bank layouts: one delimited, one fixed width. They name no real bank. A company
 * adds its own bank's layout as data on the layouts screen; nothing in the code knows a bank format.
 * These are seed and test fixtures only.
 */

export const DEMO_DELIMITED_LAYOUT: LayoutDefinition = {
  version: 1,
  kind: 'delimited',
  delimiter: ',',
  lineEnding: 'crlf',
  charset: 'ascii',
  dateFormat: 'dd/MM/yyyy',
  amountFormat: 'rupees_2dp',
  uppercase: false,
  columnHeaders: true,
  header: null,
  detail: [
    { field: 'reference', heading: 'Payment reference', required: true, maxLength: 20 },
    { field: 'beneficiaryName', heading: 'Beneficiary name', required: true, maxLength: 40 },
    { field: 'accountNumber', heading: 'Account number', required: true, maxLength: 20 },
    { field: 'ifsc', heading: 'IFSC', required: true, maxLength: 11 },
    { field: 'amount', heading: 'Amount', required: true },
    { field: 'narration', heading: 'Narration', template: 'Salary {month}', maxLength: 30 },
    { field: 'valueDate', heading: 'Value date' },
  ],
  trailer: [
    { field: 'literal', literal: 'TOTAL' },
    { field: 'count' },
    { field: 'total' },
  ],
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
      { field: 'bankReference', index: 4 },
    ],
    dateFormat: 'dd/MM/yyyy',
    amountFormat: 'rupees_2dp',
    statusMap: { SUCCESS: 'paid', FAILED: 'failed', RETURNED: 'returned' },
  },
};

export const DEMO_FIXED_LAYOUT: LayoutDefinition = {
  version: 1,
  kind: 'fixed',
  lineEnding: 'lf',
  charset: 'ascii',
  dateFormat: 'yyyyMMdd',
  amountFormat: 'paise',
  uppercase: true,
  columnHeaders: false,
  header: [
    { field: 'literal', literal: 'H', width: 1 },
    { field: 'debitAccount', width: 16, align: 'left' },
    { field: 'valueDate', width: 8 },
    { field: 'batch', width: 6, align: 'right', pad: '0' },
  ],
  detail: [
    { field: 'literal', literal: 'D', width: 1 },
    { field: 'sequence', width: 6, align: 'right', pad: '0' },
    { field: 'reference', width: 16, required: true },
    { field: 'beneficiaryName', width: 30, required: true },
    { field: 'accountNumber', width: 18, required: true },
    { field: 'ifsc', width: 11, required: true },
    { field: 'amount', width: 15, align: 'right', pad: '0', required: true },
    { field: 'narration', width: 20, template: 'Salary {month}' },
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
      { field: 'reference', start: 0, width: 16 },
      { field: 'status', start: 16, width: 8 },
      { field: 'date', start: 24, width: 8 },
      { field: 'reason', start: 32, width: 30 },
    ],
    dateFormat: 'yyyyMMdd',
    amountFormat: 'paise',
    statusMap: { OK: 'paid', REJ: 'failed', RET: 'returned' },
  },
};

export const DEMO_LAYOUTS = [
  { key: 'demo_delimited', name: 'Demo Bank (delimited)', definition: DEMO_DELIMITED_LAYOUT },
  { key: 'demo_fixed', name: 'Demo Bank (fixed width)', definition: DEMO_FIXED_LAYOUT },
] as const;
