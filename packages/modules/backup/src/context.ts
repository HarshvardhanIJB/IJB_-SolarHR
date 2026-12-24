import { createHash } from 'node:crypto';
import { getEnv, type Env } from '@solarhr/core';
import { createS3ObjectStore } from '@solarhr/core/storage';
import type { StreamingObjectStore } from '@solarhr/core/storage';
import type { Database } from '@solarhr/db';
import { parseBackupKeyring, type BackupKeyring } from './seal';
import { locateTools, type PgTools } from './pg-tools';

/** What the environment says about backups, without ever carrying a secret on to a screen. */
export interface BackupConfig {
  demo: boolean;
  hasKey: boolean;
  hasSecondBucket: boolean;
  keyBase64: string | undefined;
  binDir: string | undefined;
  second: {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
  } | null;
}

export function backupConfigFrom(env: Env = getEnv()): BackupConfig {
  const second =
    env.BACKUP_S3_ENDPOINT &&
    env.BACKUP_S3_REGION &&
    env.BACKUP_S3_BUCKET &&
    env.BACKUP_S3_ACCESS_KEY_ID &&
    env.BACKUP_S3_SECRET_ACCESS_KEY
      ? {
          endpoint: env.BACKUP_S3_ENDPOINT,
          region: env.BACKUP_S3_REGION,
          bucket: env.BACKUP_S3_BUCKET,
          accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID,
          secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY,
          forcePathStyle: env.BACKUP_S3_FORCE_PATH_STYLE,
        }
      : null;
  return {
    demo: env.DEMO_MODE,
    hasKey: Boolean(env.BACKUP_ENCRYPTION_KEY),
    hasSecondBucket: second !== null,
    keyBase64: env.BACKUP_ENCRYPTION_KEY,
    binDir: env.PG_BIN_DIR,
    second,
  };
}

/** Words for what is missing, as message keys under `backup.gap.*`. Empty in demo mode (backups are off there). */
export function configGaps(config: BackupConfig): string[] {
  if (config.demo) return [];
  const gaps: string[] = [];
  if (!config.hasKey) gaps.push('noKey');
  if (!config.hasSecondBucket) gaps.push('noSecondBucket');
  return gaps;
}

/**
 * The line the release step prints on a real site with no backup configured. One loud line, never
 * a value. Null when backups are fine, or off (demo mode).
 */
export function releaseBackupWarning(config: BackupConfig): string | null {
  if (config.demo) return null;
  if (!config.hasKey) {
    return '[release] WARNING: NO BACKUP IS CONFIGURED. BACKUP_ENCRYPTION_KEY is not set, so this site is not backed up and cannot be restored if the database is lost. See docs/DEPLOY.md, "Backup and restore".';
  }
  if (!config.hasSecondBucket) {
    return '[release] note: backups are kept in the site bucket only (no BACKUP_S3_* second bucket). A lost bucket loses the backups and the documents together. See docs/DEPLOY.md, "Backup and restore".';
  }
  return null;
}

/** Everything the services need, so a test can hand in a memory store, a clock and its own key. */
export interface BackupContext {
  db: Database;
  orgId: string;
  timezone: string;
  databaseUrl: string;
  now: () => Date;
  primary: StreamingObjectStore;
  second: StreamingObjectStore | null;
  /** Which second bucket that is (a short digest of its address), so a changed bucket is copied to again. */
  secondId: string | null;
  keys: BackupKeyring;
  tools: PgTools;
}

export function secondStoreFrom(config: BackupConfig): StreamingObjectStore | null {
  if (!config.second) return null;
  return createS3ObjectStore({ ...config.second });
}

/** A short digest naming the second bucket by its address, never the address itself. */
export function secondIdOf(config: BackupConfig): string | null {
  if (!config.second) return null;
  return createHash('sha256')
    .update(`${config.second.endpoint}|${config.second.bucket}`)
    .digest('hex')
    .slice(0, 12);
}

export function toolsFrom(config: BackupConfig): PgTools {
  return locateTools(config.binDir);
}

export function keyFrom(config: BackupConfig): BackupKeyring {
  return parseBackupKeyring(config.keyBase64);
}
