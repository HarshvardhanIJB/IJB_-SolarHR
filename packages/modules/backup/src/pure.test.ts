import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BACKUP_PREFIX, SCRATCH_PREFIX } from './constants';
import { backupConfigFrom, configGaps, releaseBackupWarning } from './context';
import { BackupError } from './errors';
import { assertDroppable, databaseNameOf, newScratchName, withDatabaseName } from './guard';
import { restoreFailureText, scrubToolText } from './pg-tools';
import { selectKeep } from './retention';
import {
  CHUNK_SIZE,
  ChunkSealer,
  keyFingerprint,
  keyIdOf,
  openBackup,
  openBackupChunks,
  openStream,
  parseBackupKeyring,
  ringOf,
  sealBackup,
} from './seal';
import { backupIsDue, localClock, restoreTestIsDue, type TickFacts } from './schedule';
import { dumpArgs } from './dump';
import { pgEnvFor, runTool } from './pg-tools';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LIVE = 'postgres://solarhr:secret@db.internal:5432/solarhr';

/** The failure code of what a call throws (undefined when it does not throw a BackupError). */
function codeOf(call: () => unknown): string | undefined {
  try {
    call();
  } catch (error) {
    return error instanceof BackupError ? error.code : undefined;
  }
  return undefined;
}

describe('sealing a backup', () => {
  const ring = (key: Buffer, id = 'k1') => ringOf(key, id);

  it('opens with the same key and not with another', () => {
    const key = randomBytes(32);
    const sealed = sealBackup(Buffer.from('PGDMP invented dump'), ring(key).current);
    expect(sealed.includes(Buffer.from('invented'))).toBe(false);
    expect(openBackup(sealed, ring(key)).toString()).toBe('PGDMP invented dump');
    expect(() => openBackup(sealed, ring(randomBytes(32)))).toThrow(/key does not fit/);
  });

  it('seals a large dump in chunks and opens it whole', () => {
    const key = randomBytes(32);
    const plain = randomBytes(CHUNK_SIZE * 3 + 123);
    const sealed = sealBackup(plain, ring(key).current);
    expect(openBackupChunks(sealed, ring(key)).length).toBe(4);
    expect(openBackup(sealed, ring(key)).equals(plain)).toBe(true);
  });

  it('refuses an altered, cut, reordered or extended file', () => {
    const key = randomBytes(32);
    const plain = randomBytes(CHUNK_SIZE * 2 + 5);
    const sealed = sealBackup(plain, ring(key).current);
    const flipped = Buffer.from(sealed);
    flipped[flipped.length - 40] = (flipped[flipped.length - 40] ?? 0) ^ 1;
    expect(codeOf(() => openBackup(flipped, ring(key)))).toBe('wrong_key');
    expect(() => openBackup(sealed.subarray(0, sealed.length - 30), ring(key))).toThrow(
      /cut short/,
    );
    expect(() => openBackup(Buffer.concat([sealed, Buffer.from('x')]), ring(key))).toThrow(
      /extra bytes/,
    );
    expect(() => openBackup(Buffer.from('not a backup at all, just text'), ring(key))).toThrow(
      /not a SolarHR backup/,
    );
    // Dropping the last chunk is caught too: the one before it is not marked final.
    const sealer = new ChunkSealer(ring(key).current);
    const unfinished = Buffer.concat(sealer.write(plain));
    expect(() => openBackup(unfinished, ring(key))).toThrow(/cut short/);
    expect(codeOf(() => openBackup(unfinished, ring(key)))).toBe('unreadable');
  });

  /** The chunk records of a sealed file: the header, then each record (length, final flag, ciphertext). */
  const records = (sealed: Buffer) => {
    const head = sealed.subarray(0, 8 + 1 + sealed[8]! + 12);
    const out: Buffer[] = [];
    for (let at = head.length; at < sealed.length;) {
      const length = sealed.readUInt32BE(at);
      out.push(sealed.subarray(at, at + 5 + length));
      at += 5 + length;
    }
    return { head, out };
  };

  it('refuses two chunks swapped, and a file spliced from two backups made with the same key', () => {
    const key = randomBytes(32);
    const first = sealBackup(randomBytes(CHUNK_SIZE * 3 + 9), ring(key).current);
    const second = sealBackup(randomBytes(CHUNK_SIZE * 3 + 9), ring(key).current);
    const a = records(first);
    const b = records(second);
    expect(a.out).toHaveLength(4);
    // Two whole chunks of the same size, in the wrong order.
    const swapped = Buffer.concat([a.head, a.out[1]!, a.out[0]!, a.out[2]!, a.out[3]!]);
    expect(codeOf(() => openBackup(swapped, ring(key)))).toBe('wrong_key');
    // The first half of one backup and the second half of another: each chunk is right for its own file only.
    const spliced = Buffer.concat([a.head, a.out[0]!, a.out[1]!, b.out[2]!, b.out[3]!]);
    expect(codeOf(() => openBackup(spliced, ring(key)))).toBe('wrong_key');
    // And the head of one with the records of another.
    expect(codeOf(() => openBackup(Buffer.concat([a.head, ...b.out]), ring(key)))).toBe(
      'wrong_key',
    );
  });

  it('says what the restore stopped at, never the tool’s own text with row values in it', () => {
    const leaky =
      'pg_restore: error: COPY failed for table "person_details": ERROR:  duplicate key value violates unique constraint\n' +
      'DETAIL:  Key (work_email)=(someone@invented.example.test) already exists.\n' +
      'CONTEXT:  COPY person_details, line 3: "someone@invented.example.test\t9876543210"';
    const text = restoreFailureText(leaky);
    expect(text).toContain('person_details');
    expect(text).not.toMatch(/invented\.example|9876543210|DETAIL|CONTEXT/);
    expect(restoreFailureText('pg_restore: error: role "old_owner" does not exist')).toContain(
      'old_owner',
    );
    // Nothing it can name: a fixed sentence, not the text.
    const unknown = restoreFailureText('something with 9876543210 in it');
    expect(unknown).not.toContain('9876543210');
  });

  it('names the key that sealed it, so a keyring can hold old and new keys', () => {
    const oldKey = randomBytes(32);
    const newKey = randomBytes(32);
    const sealed = sealBackup(Buffer.from('older backup'), { id: 'k1', key: oldKey });
    expect(keyIdOf(sealed)).toBe('k1');
    const keyring = parseBackupKeyring(
      `k2:${newKey.toString('base64')},k1:${oldKey.toString('base64')}`,
    );
    expect(keyring.current.id).toBe('k2');
    expect(openBackup(sealed, keyring).toString()).toBe('older backup');
    expect(() => openBackup(sealed, ring(newKey, 'k2'))).toThrow(
      /"k1", which is not among the keys/,
    );
  });

  it('names a key without revealing it, and checks its shape', () => {
    const key = randomBytes(32);
    expect(keyFingerprint(key)).toMatch(/^[0-9a-f]{8}$/);
    expect(keyFingerprint(key)).not.toBe(keyFingerprint(randomBytes(32)));
    expect(() => parseBackupKeyring(undefined)).toThrow(/No backup key/);
    expect(() => parseBackupKeyring(Buffer.from('short').toString('base64'))).toThrow(/32 bytes/);
    expect(parseBackupKeyring(key.toString('base64')).current.key.equals(key)).toBe(true);
    expect(parseBackupKeyring(key.toString('base64')).current.id).toBe('k1');
  });
});

describe('streaming: a dump several times larger than a chunk, with bounded memory', () => {
  const PIECE = 64 * 1024;
  async function* pieces(total: number, seed: Buffer): AsyncGenerator<Buffer> {
    for (let sent = 0; sent < total; sent += PIECE) {
      yield Buffer.concat([
        seed,
        randomBytes(Math.min(PIECE, total - sent) - seed.length),
      ]).subarray(0, Math.min(PIECE, total - sent));
    }
  }
  async function* slices(sealed: Buffer, size = 16 * 1024): AsyncGenerator<Buffer> {
    for (let offset = 0; offset < sealed.length; offset += size) {
      yield sealed.subarray(offset, offset + size);
    }
  }

  async function sealAll(total: number, ring: ReturnType<typeof ringOf>) {
    const sealer = new ChunkSealer(ring.current);
    const parts: Buffer[] = [];
    const plain = createHash('sha256');
    for await (const piece of pieces(total, Buffer.from('x'))) {
      plain.update(piece);
      parts.push(...sealer.write(piece));
    }
    parts.push(...sealer.finish());
    return { sealed: Buffer.concat(parts), sealer, plain: plain.digest('hex') };
  }

  it('seals and opens 24 MB holding no more than a couple of chunks', async () => {
    const ring = ringOf(randomBytes(32));
    const total = 24 * 1024 * 1024;
    const { sealed, sealer, plain } = await sealAll(total, ring);
    // Several times the chunk buffer, held at once never more than a chunk and a piece.
    expect(total).toBeGreaterThan(CHUNK_SIZE * 100);
    expect(sealer.peakPending).toBeLessThanOrEqual(CHUNK_SIZE + PIECE);
    const stats = { peakBuffered: 0 };
    const out = createHash('sha256');
    let opened = 0;
    for await (const chunk of openStream(slices(sealed), ring, stats)) {
      out.update(chunk);
      opened += chunk.length;
    }
    expect(opened).toBe(total);
    expect(out.digest('hex')).toBe(plain);
    expect(stats.peakBuffered).toBeLessThanOrEqual(2 * CHUNK_SIZE + 64);
  });

  it('a stream that is cut, extended, altered or missing its last chunk ends in failure', async () => {
    const ring = ringOf(randomBytes(32));
    const { sealed } = await sealAll(CHUNK_SIZE * 3 + 7, ring);
    const drain = async (source: AsyncIterable<Buffer>, keyring = ring) => {
      for await (const chunk of openStream(source, keyring)) void chunk;
    };
    await expect(drain(slices(sealed.subarray(0, sealed.length - 10)))).rejects.toThrow(
      /cut short/,
    );
    // Without its last record (the one marked final): the stream ends early.
    const lastLength = 5 + 7 + 16;
    await expect(drain(slices(sealed.subarray(0, sealed.length - lastLength)))).rejects.toThrow(
      /cut short/,
    );
    await expect(drain(slices(Buffer.concat([sealed, Buffer.from('x')])))).rejects.toThrow(
      /extra bytes/,
    );
    const flipped = Buffer.from(sealed);
    flipped[flipped.length - 40] = (flipped[flipped.length - 40] ?? 0) ^ 1;
    await expect(drain(slices(flipped))).rejects.toThrow(/key does not fit/);
    await expect(drain(slices(sealed), ringOf(randomBytes(32)))).rejects.toThrow(
      /key does not fit/,
    );
  });

  it('a tool fed from a stream that fails is killed and the call fails, never a good result', async () => {
    async function* failing(): AsyncGenerator<Buffer> {
      yield Buffer.from('some bytes');
      throw new Error('the stream was cut');
    }
    await expect(
      runTool(process.execPath, ['-e', 'process.stdin.resume()'], {}, { stdinStream: failing() }),
    ).rejects.toThrow(/the stream was cut/);
    async function* fine(): AsyncGenerator<Buffer> {
      yield Buffer.from('all of it');
    }
    const ok = await runTool(
      process.execPath,
      ['-e', 'process.stdin.resume()'],
      {},
      { stdinStream: fine() },
    );
    expect(ok.code).toBe(0);
  });

  it('a tool whose output cannot be taken is stopped and the call fails, not left waiting', async () => {
    await expect(
      runTool(
        process.execPath,
        ['-e', 'const b=Buffer.alloc(65536,1);for(let i=0;i<500;i++)process.stdout.write(b)'],
        {},
        {
          onStdout: async () => {
            throw new Error('the bucket refused the part');
          },
        },
      ),
    ).rejects.toThrow(/the bucket refused the part/);
  });

  it('a tool that writes a lot is read with back-pressure, one piece at a time', async () => {
    let running = 0;
    let most = 0;
    let bytes = 0;
    const result = await runTool(
      process.execPath,
      ['-e', 'const b=Buffer.alloc(65536,1);for(let i=0;i<200;i++)process.stdout.write(b)'],
      {},
      {
        onStdout: async (chunk) => {
          running += 1;
          most = Math.max(most, running);
          bytes += chunk.length;
          await new Promise((r) => setTimeout(r, 1));
          running -= 1;
        },
      },
    );
    expect(result.code).toBe(0);
    expect(bytes).toBe(200 * 65536);
    expect(most).toBe(1);
  });
});

describe('what is due, from stored times and the organisation’s clock', () => {
  const IST = 'Asia/Kolkata';
  // 02:00 IST is 20:30 UTC the evening before.
  const at = (iso: string) => new Date(iso);
  const facts = (over: Partial<TickFacts>): TickFacts => ({
    now: at('2031-03-04T10:00:00Z'),
    timezone: IST,
    backupAt: '02:00',
    restoreTestAt: '03:00',
    lastBackupStartedAt: null,
    lastGoodBackupAt: null,
    lastRestoreStartedAt: null,
    ...over,
  });

  it('reads the organisation’s day and time, not UTC', () => {
    expect(localClock(IST, at('2031-03-03T20:45:00Z'))).toEqual({
      date: '2031-03-04',
      hm: '02:15',
    });
    expect(localClock(IST, at('2031-03-03T18:29:00Z'))).toEqual({
      date: '2031-03-03',
      hm: '23:59',
    });
  });

  it('runs the first backup at once, and the nightly one after its time, once a day', () => {
    expect(backupIsDue(facts({}))).toBe(true);
    // Last night's backup (02:00 IST on the 3rd); now 01:00 IST on the 4th: not yet.
    const last = at('2031-03-02T20:40:00Z');
    expect(
      backupIsDue(
        facts({
          now: at('2031-03-03T19:30:00Z'),
          lastBackupStartedAt: last,
          lastGoodBackupAt: last,
        }),
      ),
    ).toBe(false);
    // 02:05 IST on the 4th: due.
    expect(
      backupIsDue(
        facts({
          now: at('2031-03-03T20:35:00Z'),
          lastBackupStartedAt: last,
          lastGoodBackupAt: last,
        }),
      ),
    ).toBe(true);
    // Done at 02:05; at 09:00 the same day: not due.
    const done = at('2031-03-03T20:35:00Z');
    expect(
      backupIsDue(
        facts({
          now: at('2031-03-04T03:30:00Z'),
          lastBackupStartedAt: done,
          lastGoodBackupAt: done,
        }),
      ),
    ).toBe(false);
  });

  it('catches up after a sleep: a good backup more than a day old is due whatever the time', () => {
    const old = at('2031-03-01T20:40:00Z');
    expect(
      backupIsDue(
        facts({ now: at('2031-03-04T10:00:00Z'), lastBackupStartedAt: old, lastGoodBackupAt: old }),
      ),
    ).toBe(true);
  });

  it('does not retry a failed night more than once an hour', () => {
    const good = at('2031-03-01T20:40:00Z');
    const tried = at('2031-03-04T09:40:00Z');
    expect(backupIsDue(facts({ lastBackupStartedAt: tried, lastGoodBackupAt: good }))).toBe(false);
    expect(
      backupIsDue(
        facts({
          now: at('2031-03-04T10:45:00Z'),
          lastBackupStartedAt: tried,
          lastGoodBackupAt: good,
        }),
      ),
    ).toBe(true);
  });

  it('tests a restore only when there is a backup, after its time, once a day, or at once when over a day old', () => {
    const good = at('2031-03-03T20:35:00Z');
    expect(restoreTestIsDue(facts({ lastGoodBackupAt: null }))).toBe(false);
    expect(restoreTestIsDue(facts({ lastGoodBackupAt: good }))).toBe(true);
    const tested = at('2031-03-03T21:35:00Z');
    expect(
      restoreTestIsDue(
        facts({
          now: at('2031-03-04T03:30:00Z'),
          lastGoodBackupAt: good,
          lastRestoreStartedAt: tested,
        }),
      ),
    ).toBe(false);
    expect(
      restoreTestIsDue(
        facts({
          now: at('2031-03-04T21:40:00Z'),
          lastGoodBackupAt: good,
          lastRestoreStartedAt: tested,
        }),
      ),
    ).toBe(true);
    expect(
      restoreTestIsDue(
        facts({
          now: at('2031-03-08T10:00:00Z'),
          lastGoodBackupAt: good,
          lastRestoreStartedAt: tested,
        }),
      ),
    ).toBe(true);
  });
});

describe('the scratch database drop guard', () => {
  const created = new Set<string>();
  const name = newScratchName(new Date('2026-12-01T00:00:00Z'), 'ab12CD34');
  created.add(name);

  it('makes names with the fixed prefix', () => {
    expect(name.startsWith(SCRATCH_PREFIX)).toBe(true);
    expect(name).toMatch(/^solarhr_restore_[0-9]+_ab12cd34$/);
  });

  it('allows the scratch database this run created', () => {
    expect(() =>
      assertDroppable({ name, createdThisRun: created, liveDatabaseUrl: LIVE }),
    ).not.toThrow();
  });

  it('refuses the live database, even if it were listed', () => {
    expect(() =>
      assertDroppable({
        name: 'solarhr',
        createdThisRun: new Set(['solarhr']),
        liveDatabaseUrl: LIVE,
      }),
    ).toThrow(/not a restore-test scratch name/);
    const odd = `${SCRATCH_PREFIX}live`;
    expect(() =>
      assertDroppable({
        name: odd,
        createdThisRun: new Set([odd]),
        liveDatabaseUrl: withDatabaseName(LIVE, odd),
      }),
    ).toThrow(/database the site is running on/);
  });

  it('refuses a prefixed database that this run did not create', () => {
    expect(() =>
      assertDroppable({
        name: `${SCRATCH_PREFIX}1_other`,
        createdThisRun: created,
        liveDatabaseUrl: LIVE,
      }),
    ).toThrow(/did not create/);
  });

  it('refuses names that could carry more than a name', () => {
    for (const bad of [
      `${SCRATCH_PREFIX}x"; drop database solarhr; --`,
      `${SCRATCH_PREFIX}A_B`,
      '',
    ]) {
      expect(() =>
        assertDroppable({ name: bad, createdThisRun: new Set([bad]), liveDatabaseUrl: LIVE }),
      ).toThrow(BackupError);
    }
  });

  it('reads the database name of an address', () => {
    expect(databaseNameOf(LIVE)).toBe('solarhr');
    expect(databaseNameOf(withDatabaseName(LIVE, 'other'))).toBe('other');
  });
});

describe('retention', () => {
  const day = (d: number) => {
    const at = new Date(Date.UTC(2026, 10, 1) + d * 86_400_000);
    return { day: at.toISOString().slice(0, 10), startedAt: at };
  };
  const runs = Array.from({ length: 120 }, (_, i) => ({
    id: `r${i}`,
    ...day(i),
    restoreTested: false,
  }));

  it('keeps 7 daily, 4 weekly and 12 monthly, newest first', () => {
    const keep = selectKeep(runs, { keepDaily: 7, keepWeekly: 4, keepMonthly: 12 });
    // The newest 7 days are all kept.
    for (let i = 113; i < 120; i += 1) expect(keep.has(`r${i}`)).toBe(true);
    // 120 daily runs shrink to well under 30.
    expect(keep.size).toBeLessThan(25);
    expect(keep.size).toBeGreaterThan(10);
    // An ordinary mid-history day is dropped.
    expect(keep.has('r50')).toBe(false);
  });

  it('always keeps the newest backup and the newest one a restore test passed on', () => {
    const marked = runs.map((r) => (r.id === 'r3' ? { ...r, restoreTested: true } : r));
    const keep = selectKeep(marked, { keepDaily: 1, keepWeekly: 0, keepMonthly: 0 });
    expect(keep.has('r119')).toBe(true);
    expect(keep.has('r3')).toBe(true);
  });
});

describe('what the environment says', () => {
  const base = { NODE_ENV: 'test', APP_URL: 'http://localhost:3000' } as never;
  it('names the gaps of a real site and none for a demo', () => {
    const real = backupConfigFrom({ ...(base as object), DEMO_MODE: false } as never);
    expect(configGaps(real)).toEqual(['noKey', 'noSecondBucket']);
    expect(releaseBackupWarning(real)).toMatch(/NO BACKUP IS CONFIGURED/);
    const demo = backupConfigFrom({ ...(base as object), DEMO_MODE: true } as never);
    expect(configGaps(demo)).toEqual([]);
    expect(releaseBackupWarning(demo)).toBeNull();
  });

  it('says only the second bucket is missing when the key is set', () => {
    const cfg = backupConfigFrom({
      DEMO_MODE: false,
      BACKUP_ENCRYPTION_KEY: 'x'.repeat(43) + '=',
    } as never);
    expect(configGaps(cfg)).toEqual(['noSecondBucket']);
    expect(releaseBackupWarning(cfg)).toMatch(/second bucket/);
  });
});

describe('tool output', () => {
  it('drops addresses and password lines', () => {
    const text = scrubToolText(
      'connection to postgres://u:p@h/db failed\npassword authentication failed',
    );
    expect(text).not.toContain('postgres://');
    expect(text).not.toMatch(/password authentication/);
  });
  it('puts the password in the child environment, never in the arguments', () => {
    const url = 'postgres://solarhr:s3cret-pass@db.internal:5432/solarhr?sslmode=require';
    const env = pgEnvFor(url);
    expect(env['PGPASSWORD']).toBe('s3cret-pass');
    expect(env['PGSSLMODE']).toBe('require');
    expect(dumpArgs('00000003-0000001B-1').join(' ')).not.toMatch(/s3cret|postgres:\/\/|solarhr@/);
  });
  it('keeps the prefix constant', () => {
    expect(BACKUP_PREFIX).toBe('backups/');
  });
});

describe('the restore scripts a person runs by hand', () => {
  const packageDir = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  const run = (script: string, args: string[], env: Record<string, string>) =>
    spawnSync(process.execPath, ['--import', 'tsx', join('src', script), ...args], {
      cwd: packageDir,
      env: { PATH: process.env['PATH'] ?? '', ...env },
      encoding: 'utf8',
    });

  it('open-backup leaves no half-opened plain dump when the file is damaged, and never overwrites a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'solarhr-open-'));
    try {
      const key = randomBytes(32);
      const sealed = sealBackup(randomBytes(CHUNK_SIZE * 2 + 5), ringOf(key).current);
      const damaged = Buffer.from(sealed);
      damaged[damaged.length - 40] = (damaged[damaged.length - 40] ?? 0) ^ 1;
      writeFileSync(join(dir, 'damaged.shrbak'), damaged);
      writeFileSync(join(dir, 'good.shrbak'), sealed);
      const env = { BACKUP_ENCRYPTION_KEY: key.toString('base64') };
      const failed = run('open-run.ts', [join(dir, 'damaged.shrbak'), join(dir, 'out.dump')], env);
      expect(failed.status).toBe(1);
      expect(existsSync(join(dir, 'out.dump'))).toBe(false);
      writeFileSync(join(dir, 'taken.dump'), 'mine');
      const refused = run('open-run.ts', [join(dir, 'good.shrbak'), join(dir, 'taken.dump')], env);
      expect(refused.status).toBe(1);
      expect(readFileSync(join(dir, 'taken.dump'), 'utf8')).toBe('mine');
      const ok = run('open-run.ts', [join(dir, 'good.shrbak'), join(dir, 'fine.dump')], env);
      expect(ok.status, ok.stderr).toBe(0);
      expect(readFileSync(join(dir, 'fine.dump')).length).toBe(CHUNK_SIZE * 2 + 5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('restore-backup takes its target address from the environment, never from an argument', () => {
    const key = randomBytes(32).toString('base64');
    // An address on the command line is not accepted (it would be a manifest file name, and the target is missing).
    const refused = run('restore-run.ts', ['dump.shrbak', 'postgres://u:pw@localhost/x'], {
      BACKUP_ENCRYPTION_KEY: key,
    });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toMatch(/RESTORE_TARGET_URL/);
    expect(`${refused.stdout}${refused.stderr}`).not.toContain('pw@');
  }, 60_000);
});
