/** Why a backup or a restore test failed, as a code a screen can show and a test can assert. */
export type BackupFailure =
  | 'not_configured'
  | 'tool_missing'
  | 'tool_version'
  | 'dump_failed'
  | 'too_large'
  | 'storage_failed'
  | 'no_backup'
  | 'dump_missing'
  | 'checksum_mismatch'
  | 'wrong_key'
  | 'unreadable'
  | 'scratch_failed'
  | 'restore_failed'
  | 'migration_level'
  | 'table_missing'
  | 'row_counts'
  | 'field_decrypt'
  | 'audit_trail'
  | 'unsafe_drop';

/** A failure with a plain reason. The message never holds a connection string, key or row value. */
export class BackupError extends Error {
  readonly code: BackupFailure;
  constructor(code: BackupFailure, message: string) {
    super(message);
    this.name = 'BackupError';
    this.code = code;
  }
}
