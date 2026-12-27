/*
 * Plain constants of the payroll outputs module, safe to import from browser code.
 */

/** Audit entity types. */
export const AUDIT = {
  outputs: 'payroll.outputs',
  payslip: 'payroll.payslip',
  register: 'payroll.register',
  bankFile: 'payroll.bank_file',
  payment: 'payroll.payment',
  layout: 'payroll.bank_layout',
  mapping: 'payroll.ledger_mapping',
  journal: 'payroll.journal',
  settings: 'payroll.output_settings',
  cost: 'payroll.cost_report',
  documentLayout: 'payroll.document_layout',
} as const;

/** Purposes of the sealed columns (`<table>.<column>`). */
export const SEAL = {
  slip: 'payroll_payslips.data',
  row: 'payroll_register_rows.row',
  bankTotal: 'payroll_bank_files.total',
  amount: 'payroll_payments.amount',
} as const;

/** Document types of the files this module stores. Each is readable only through this module's own procedures. */
export const DOC_TYPES = {
  payslip: 'payroll_payslip',
  register: 'payroll_register',
  bankFile: 'payroll_bank_file',
  journal: 'payroll_journal',
} as const;

/**
 * Permissions no role holds. A document type names one as its `readPermission`, so the generic
 * document routes can never open these files: only this module's procedures, after their own checks,
 * add the permission to a session for the one read.
 */
export const FILE_ACCESS = {
  payslip: 'payroll.payslip.file_access',
  output: 'payroll.output.file_access',
  bank: 'payroll.bankfile.file_access',
} as const;

/** The approval entity of a bank file release. */
export const RELEASE_ENTITY = 'payroll.bank_file_release';

/** The approval entity of a change to how a payslip, register or statement looks. */
export const LAYOUT_ENTITY = 'payroll.document_layout_change';

/** The queue the worker reads output jobs from. The payload carries nothing: work is read from the database. */
export const OUTPUTS_QUEUE = 'payroll-outputs.generate';

export const EVENTS = {
  slipReady: 'payroll.payslip.ready',
  /** WP-39: the slip of a payment after exit is a payment advice, and the notice says so. */
  adviceReady: 'payroll.payslip.advice_ready',
  /** Released held pay of someone whose sign-in was opened again, or kept open longer, to read it. */
  heldReady: 'payroll.payslip.held_ready',
} as const;

/** Stable codes of why generation stopped. */
export const OUTPUT_ERRORS = {
  totalsMismatch: 'TOTALS_MISMATCH',
  failed: 'GENERATION_FAILED',
  /** A release slip could not be made: the held month's register row is missing. Tried again each pass. */
  releaseSlipWaiting: 'RELEASE_SLIP_WAITING',
} as const;
