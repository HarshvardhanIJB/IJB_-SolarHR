/** Every backup object lives under this prefix; pruning never touches a key outside it. */
export const BACKUP_PREFIX = 'backups/';
/** A scratch database made by a restore test starts with this. Nothing else is ever dropped. */
export const SCRATCH_PREFIX = 'solarhr_restore_';
/** A backup older than this many hours raises a notification (a nightly job, with slack). */
export const STALE_AFTER_HOURS = 26;
/** Largest dump the worker holds in memory to seal and upload. A bigger one needs multipart upload. */
export const MAX_DUMP_BYTES = 200 * 1024 * 1024;
export const DEFAULT_RETENTION = { keepDaily: 7, keepWeekly: 4, keepMonthly: 12 } as const;

export const BACKUP_QUEUE = 'backup.nightly';
export const RESTORE_TEST_QUEUE = 'backup.restore-test';
export const BACKUP_WATCH_QUEUE = 'backup.watch';
