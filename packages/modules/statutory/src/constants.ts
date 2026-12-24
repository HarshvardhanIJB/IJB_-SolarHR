/*
 * Plain constants of the statutory module, safe to import from browser code.
 */

/** Audit entity types. */
export const AUDIT = {
  obligation: 'statutory.obligation',
  filing: 'statutory.filing',
  file: 'statutory.file',
  challan: 'statutory.challan',
  layout: 'statutory.layout',
  register: 'statutory.register',
  registerTemplate: 'statutory.register_template',
  settings: 'statutory.settings',
  owner: 'statutory.owner',
  muster: 'statutory.muster',
  musterLayout: 'statutory.muster_layout',
  musterNote: 'statutory.muster_note',
} as const;

/** Purposes of the sealed columns (`<table>.<column>`). */
export const SEAL = {
  payload: 'statutory_filings.payload',
  totals: 'statutory_filings.totals',
  fileTotals: 'statutory_filing_files.totals',
} as const;

/** Document types of the files this module stores. */
export const DOC_TYPES = {
  /** Return files: hold full identifiers and wages. Readable only through this module's procedures. */
  file: 'statutory_file',
  /** Registers: hold wages and attendance. Readable only through this module's procedures. */
  register: 'statutory_register',
  /** Challans and acknowledgements the company uploads as proof. Readable with the filing. */
  proof: 'statutory_proof',
} as const;

/** Permissions no role holds: a restricted document type names one as its `readPermission`. */
export const FILE_ACCESS = {
  file: 'statutory.file.file_access',
  register: 'statutory.register.file_access',
} as const;

/** The approval entity of a challan or acknowledgement record (a second person confirms it). */
export const CHALLAN_ENTITY = 'statutory.challan';

/** The owner type documents of this module are attached to. */
export const DOC_OWNER = 'statutory.obligation';

export const EVENTS = { reminder: 'statutory.obligation.reminder' } as const;

/** Queue the worker reads register jobs and reminders from. */
export const QUEUES = {
  reminders: 'statutory.reminders',
  registers: 'statutory.registers',
} as const;

/** Stable codes of why preparing or making a file was refused. */
export const FILING_ERRORS = {
  totalsMismatch: 'TOTALS_MISMATCH',
  blocked: 'BLOCKED',
  noRuns: 'NO_RUNS',
  fileInvalid: 'FILE_INVALID',
} as const;

/**
 * Decisions made in this module that a consultant must confirm. Each is a question; the words are in
 * `statutory.json` under `questions.<id>`. They are listed on the settings page and in the handoff.
 */
export const CONSULTANT_QUESTIONS = [
  'arrears',
  'supplementary',
  'adminCharges',
  'voluntaryPf',
  'ncpDays',
  'wageRounding',
  'heldPay',
  'esiReason',
  'ptState',
  'layouts',
  'registers',
] as const;
export type ConsultantQuestion = (typeof CONSULTANT_QUESTIONS)[number];
