/** Every backup object lives under this prefix; pruning never touches a key outside it. */
export const BACKUP_PREFIX = 'backups/';
/** A scratch database made by a restore test starts with this. Nothing else is ever dropped. */
export const SCRATCH_PREFIX = 'solarhr_restore_';
/** A backup older than this many hours raises a notification (a nightly job, with slack). */
export const STALE_AFTER_HOURS = 26;
/** The most memory a backup holds for the upload at once: one multipart part (S3 needs at least 5 MiB). */
export const UPLOAD_PART_BYTES = 8 * 1024 * 1024;
export const DEFAULT_RETENTION = { keepDaily: 7, keepWeekly: 4, keepMonthly: 12 } as const;

/** The one job: it looks at the clock every quarter of an hour and runs what is due. */
export const BACKUP_TICK_QUEUE = 'backup.tick';
