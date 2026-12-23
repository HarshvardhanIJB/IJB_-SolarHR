import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { BackupError } from './errors';

/*
 * The file that leaves the worker: MAGIC | IV (12) | AES-256-GCM ciphertext | tag (16). The key is a
 * 32-byte secret from the environment (BACKUP_ENCRYPTION_KEY), never stored in the database. The
 * manifest holds a fingerprint of the key so a wrong key is told apart from a damaged file.
 */

const MAGIC = Buffer.from('SHRBAK01', 'utf8');

export function parseBackupKey(base64: string | undefined): Buffer {
  if (!base64) {
    throw new BackupError('not_configured', 'No backup key is set (BACKUP_ENCRYPTION_KEY).');
  }
  const key = Buffer.from(base64, 'base64');
  if (key.length !== 32) {
    throw new BackupError('not_configured', 'The backup key must be 32 bytes in base64.');
  }
  return key;
}

/** Eight hex characters that name a key without revealing it. */
export function keyFingerprint(key: Buffer): string {
  return createHash('sha256').update('solarhr-backup-key|').update(key).digest('hex').slice(0, 8);
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function sealBackup(plain: Buffer, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(MAGIC);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, iv, body, cipher.getAuthTag()]);
}

/** Opens a sealed file; says in words whether the file is not ours or the key does not fit it. */
export function openBackup(sealed: Buffer, key: Buffer): Buffer {
  if (sealed.length < MAGIC.length + 12 + 16 || !sealed.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BackupError(
      'unreadable',
      'The file is not a SolarHR backup (its header is missing).',
    );
  }
  const iv = sealed.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = sealed.subarray(sealed.length - 16);
  const body = sealed.subarray(MAGIC.length + 12, sealed.length - 16);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(MAGIC);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new BackupError(
      'wrong_key',
      'The backup could not be opened: the key does not fit it, or the file was altered.',
    );
  }
}
