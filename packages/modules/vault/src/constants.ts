/** Approval entity types. */
export const POLICY_ENTITY = 'vault.signature_policy';
export const RELEASE_ENTITY = 'vault.hold_release';
export const EXPORT_ENTITY = 'vault.export';

/** Audit entity types of the records that are not approval entities. */
export const HOLD_AUDIT = 'vault.hold';
export const CHECKLIST_AUDIT = 'vault.checklist_item';
export const FILE_AUDIT = 'vault.person_file';

export const EXPORT_DOCUMENT_TYPE = 'vault_export';
/** Held by no role, so the generic document routes never open a bundle. */
export const EXPORT_FILE_ACCESS = 'vault.export.file_access';
export const EXPORT_OWNER_TYPE = 'vault.export';

/** A bundle's life: long enough to fetch it, not long enough to become a second archive. */
export const EXPORT_KEEP_DAYS = 7;
/** A bundle larger than this is split into numbered parts, with one index across them. */
export const EXPORT_PART_BYTES = 100 * 1024 * 1024;
export const EXPORT_PART_LIMIT_BYTES = 200 * 1024 * 1024;

/** The groups a person's file is read in, in the order they are shown. */
export const FILE_GROUPS = [
  'identity',
  'offer',
  'joining',
  'statutory',
  'pay',
  'letters',
  'exit',
  'other',
] as const;
export type FileGroup = (typeof FILE_GROUPS)[number];

export const CHECK_STATES = [
  'present',
  'missing',
  'unsigned',
  'expired',
  'awaiting_verification',
  'not_visible',
] as const;
export type CheckState = (typeof CHECK_STATES)[number];

export const CHECK_SOURCE_KINDS = ['document_type', 'onboarding_item', 'onboarding_form'] as const;
export type CheckSourceKind = (typeof CHECK_SOURCE_KINDS)[number];

export const EMPLOYMENT_TYPES = [
  'permanent',
  'fixed_term',
  'probation',
  'intern',
  'consultant',
] as const;
export type EmploymentKind = (typeof EMPLOYMENT_TYPES)[number];

/** How far ahead the overview looks for expiries unless asked otherwise. */
export const EXPIRY_WINDOW_DAYS = 60;
