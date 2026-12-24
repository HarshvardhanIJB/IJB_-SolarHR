import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { BackupError } from './errors';

/*
 * The file that leaves the worker, format 2: authenticated encryption in chunks.
 *
 *   header  MAGIC "SHRBAK02" | key id length (1) | key id | nonce prefix (8) | chunk size (4)
 *   chunk   ciphertext length (4) | final flag (1) | AES-256-GCM ciphertext and tag
 *
 * Each chunk has its own nonce (the prefix and the chunk's number) and authenticates the whole header,
 * its number and whether it is the last, so a chunk cannot be moved, repeated, dropped or cut off
 * without the opening failing. The key id names the key in the keyring (`BACKUP_ENCRYPTION_KEY`), so a
 * new key can be added in front without orphaning the backups sealed with an older one. The key itself
 * is never stored in the database; the manifest holds its id and a short fingerprint.
 */

const MAGIC = Buffer.from('SHRBAK02', 'utf8');
export const CHUNK_SIZE = 64 * 1024;
const TAG = 16;

export interface BackupKey {
  id: string;
  key: Buffer;
}
export interface BackupKeyring {
  /** Seals new backups. */
  current: BackupKey;
  /** Every key that may open an older backup, by id (the current one too). */
  byId: Map<string, Buffer>;
}

const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;

/** `id:base64,id2:base64` (first seals) or one bare base64 key (id `k1`). */
export function parseBackupKeyring(spec: string | undefined): BackupKeyring {
  if (!spec) {
    throw new BackupError('not_configured', 'No backup key is set (BACKUP_ENCRYPTION_KEY).');
  }
  const byId = new Map<string, Buffer>();
  let current: BackupKey | undefined;
  for (const [index, part] of spec.split(',').entries()) {
    const separator = part.indexOf(':');
    const id =
      separator < 0 ? (index === 0 ? 'k1' : `k${index + 1}`) : part.slice(0, separator).trim();
    const key = Buffer.from(
      separator < 0 ? part.trim() : part.slice(separator + 1).trim(),
      'base64',
    );
    if (!KEY_ID.test(id) || key.length !== 32 || byId.has(id)) {
      throw new BackupError(
        'not_configured',
        'The backup key must be 32 bytes in base64, with an optional id before a colon.',
      );
    }
    byId.set(id, key);
    current ??= { id, key };
  }
  return { current: current!, byId };
}

/** A keyring holding one key (tests, tools). */
export function ringOf(key: Buffer, id = 'k1'): BackupKeyring {
  return { current: { id, key }, byId: new Map([[id, key]]) };
}

/** Eight hex characters that name a key without revealing it. */
export function keyFingerprint(key: Buffer): string {
  return createHash('sha256').update('solarhr-backup-key|').update(key).digest('hex').slice(0, 8);
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function header(keyId: string, prefix: Buffer): Buffer {
  const id = Buffer.from(keyId, 'utf8');
  const size = Buffer.alloc(4);
  size.writeUInt32BE(CHUNK_SIZE);
  return Buffer.concat([MAGIC, Buffer.from([id.length]), id, prefix, size]);
}

function chunkParts(head: Buffer, prefix: Buffer, index: number, final: boolean) {
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(index);
  return {
    iv: Buffer.concat([prefix, counter]),
    aad: Buffer.concat([head, counter, Buffer.from([final ? 1 : 0])]),
  };
}

/** Seals a stream in pieces: `write` takes plain bytes and returns sealed chunks as they fill; `finish` returns the rest. */
export class ChunkSealer {
  private readonly prefix = randomBytes(8);
  private readonly head: Buffer;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private index = 0;
  private started = false;
  plainBytes = 0;
  /** The most plain bytes this sealer ever held at once (about one chunk plus the piece in hand). */
  peakPending = 0;

  constructor(private readonly key: BackupKey) {
    this.head = header(key.id, this.prefix);
  }

  private emit(plain: Buffer, final: boolean): Buffer {
    const { iv, aad } = chunkParts(this.head, this.prefix, this.index, final);
    this.index += 1;
    const cipher = createCipheriv('aes-256-gcm', this.key.key, iv);
    cipher.setAAD(aad);
    const body = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    const lead = Buffer.alloc(5);
    lead.writeUInt32BE(body.length);
    lead[4] = final ? 1 : 0;
    return Buffer.concat([lead, body]);
  }

  private take(): Buffer {
    const all = Buffer.concat(this.pending);
    this.pending = [];
    this.pendingBytes = 0;
    return all;
  }

  private begin(out: Buffer[]) {
    if (!this.started) {
      this.started = true;
      out.push(this.head);
    }
  }

  write(data: Buffer): Buffer[] {
    const out: Buffer[] = [];
    this.begin(out);
    this.plainBytes += data.length;
    this.pending.push(data);
    this.pendingBytes += data.length;
    this.peakPending = Math.max(this.peakPending, this.pendingBytes);
    while (this.pendingBytes > CHUNK_SIZE) {
      const all = this.take();
      out.push(this.emit(all.subarray(0, CHUNK_SIZE), false));
      const rest = all.subarray(CHUNK_SIZE);
      this.pending = [rest];
      this.pendingBytes = rest.length;
    }
    return out;
  }

  finish(): Buffer[] {
    const out: Buffer[] = [];
    this.begin(out);
    out.push(this.emit(this.take(), true));
    return out;
  }
}

export function sealBackup(plain: Buffer, key: BackupKey): Buffer {
  const sealer = new ChunkSealer(key);
  return Buffer.concat([...sealer.write(plain), ...sealer.finish()]);
}

/** The id of the key a sealed file names, without opening it. */
export function keyIdOf(sealed: Buffer): string {
  if (sealed.length < MAGIC.length + 1 || !sealed.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BackupError(
      'unreadable',
      'The file is not a SolarHR backup (its header is missing).',
    );
  }
  const length = sealed[MAGIC.length]!;
  return sealed.subarray(MAGIC.length + 1, MAGIC.length + 1 + length).toString('utf8');
}

/** Opens a sealed file into its plain chunks, in order; says in words whether the file or the key is at fault. */
export function openBackupChunks(sealed: Buffer, keyring: BackupKeyring): Buffer[] {
  const id = keyIdOf(sealed);
  const idLength = sealed[MAGIC.length]!;
  const headLength = MAGIC.length + 1 + idLength + 8 + 4;
  if (sealed.length < headLength) {
    throw new BackupError('unreadable', 'The backup is cut short: its header is incomplete.');
  }
  const head = sealed.subarray(0, headLength);
  const prefix = sealed.subarray(headLength - 12, headLength - 4);
  const key = keyring.byId.get(id);
  if (!key) {
    throw new BackupError(
      'wrong_key',
      `This backup was sealed with key "${id}", which is not among the keys on this site.`,
    );
  }
  const out: Buffer[] = [];
  let offset = headLength;
  let index = 0;
  for (;;) {
    if (offset + 5 > sealed.length) {
      throw new BackupError(
        'unreadable',
        'The backup is cut short: it ends before its last chunk.',
      );
    }
    const length = sealed.readUInt32BE(offset);
    const final = sealed[offset + 4] === 1;
    const body = sealed.subarray(offset + 5, offset + 5 + length);
    if (body.length !== length || length < TAG) {
      throw new BackupError('unreadable', 'The backup is cut short: a chunk is incomplete.');
    }
    const { iv, aad } = chunkParts(head, prefix, index, final);
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(aad);
      decipher.setAuthTag(body.subarray(length - TAG));
      out.push(Buffer.concat([decipher.update(body.subarray(0, length - TAG)), decipher.final()]));
    } catch {
      throw new BackupError(
        'wrong_key',
        'The backup could not be opened: the key does not fit it, or the file was altered.',
      );
    }
    offset += 5 + length;
    index += 1;
    if (final) break;
  }
  if (offset !== sealed.length) {
    throw new BackupError('unreadable', 'The backup has extra bytes after its last chunk.');
  }
  return out;
}

export function openBackup(sealed: Buffer, keyring: BackupKeyring): Buffer {
  return Buffer.concat(openBackupChunks(sealed, keyring));
}

/** Reads exact numbers of bytes from a stream of pieces, holding only what it has been asked for. */
class ByteReader {
  private queue: Buffer[] = [];
  private queued = 0;
  private ended = false;
  peak = 0;

  constructor(private readonly source: AsyncIterator<Buffer>) {}

  private async fill(n: number): Promise<void> {
    while (this.queued < n && !this.ended) {
      const next = await this.source.next();
      if (next.done) this.ended = true;
      else {
        this.queue.push(next.value);
        this.queued += next.value.length;
        this.peak = Math.max(this.peak, this.queued);
      }
    }
  }

  private take(n: number): Buffer {
    const all = this.queue.length === 1 ? this.queue[0]! : Buffer.concat(this.queue);
    const out = all.subarray(0, n);
    const rest = all.subarray(n);
    this.queue = rest.length > 0 ? [rest] : [];
    this.queued = rest.length;
    return out;
  }

  /** Exactly `n` bytes, or the file is cut short. */
  async exact(n: number, what: string): Promise<Buffer> {
    await this.fill(n);
    if (this.queued < n) {
      throw new BackupError('unreadable', `The backup is cut short: it ends inside ${what}.`);
    }
    return this.take(n);
  }

  /** True when anything at all is left. */
  async more(): Promise<boolean> {
    await this.fill(1);
    return this.queued > 0;
  }
}

/**
 * Opens a sealed stream chunk by chunk, holding about one chunk at a time. It yields each plain chunk
 * only after it has been authenticated; the last chunk's final flag decides success: a stream that
 * ends before it, or carries bytes after it, throws instead of finishing, so a restore fed from it
 * can never count as good.
 */
export async function* openStream(
  source: AsyncIterable<Buffer>,
  keyring: BackupKeyring,
  stats: { peakBuffered: number } = { peakBuffered: 0 },
): AsyncGenerator<Buffer> {
  const reader = new ByteReader(source[Symbol.asyncIterator]());
  const lead = await reader.exact(MAGIC.length + 1, 'the header');
  if (!lead.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BackupError(
      'unreadable',
      'The file is not a SolarHR backup (its header is missing).',
    );
  }
  const idLength = lead[MAGIC.length]!;
  const rest = await reader.exact(idLength + 8 + 4, 'the header');
  const id = rest.subarray(0, idLength).toString('utf8');
  const prefix = rest.subarray(idLength, idLength + 8);
  const head = Buffer.concat([lead, rest]);
  const key = keyring.byId.get(id);
  if (!key) {
    throw new BackupError(
      'wrong_key',
      `This backup was sealed with key "${id}", which is not among the keys on this site.`,
    );
  }
  let index = 0;
  for (;;) {
    const record = await reader.exact(5, 'a chunk');
    const length = record.readUInt32BE(0);
    const final = record[4] === 1;
    if (length < TAG || length > CHUNK_SIZE + TAG) {
      throw new BackupError('unreadable', 'The backup is damaged: a chunk has an impossible size.');
    }
    const body = await reader.exact(length, 'a chunk');
    const { iv, aad } = chunkParts(head, prefix, index, final);
    let plain: Buffer;
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(aad);
      decipher.setAuthTag(body.subarray(length - TAG));
      plain = Buffer.concat([decipher.update(body.subarray(0, length - TAG)), decipher.final()]);
    } catch {
      throw new BackupError(
        'wrong_key',
        'The backup could not be opened: the key does not fit it, or the file was altered.',
      );
    }
    stats.peakBuffered = Math.max(stats.peakBuffered, reader.peak);
    index += 1;
    if (final) {
      if (await reader.more()) {
        throw new BackupError('unreadable', 'The backup has extra bytes after its last chunk.');
      }
      yield plain;
      return;
    }
    yield plain;
  }
}
