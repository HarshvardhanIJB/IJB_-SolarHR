import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BACKUP_PREFIX, SCRATCH_PREFIX } from './constants';
import { backupConfigFrom, configGaps, releaseBackupWarning } from './context';
import { BackupError } from './errors';
import { assertDroppable, databaseNameOf, newScratchName, withDatabaseName } from './guard';
import { scrubToolText } from './pg-tools';
import { selectKeep } from './retention';
import { keyFingerprint, openBackup, parseBackupKey, sealBackup } from './seal';

const LIVE = 'postgres://solarhr:secret@db.internal:5432/solarhr';

describe('sealing a backup', () => {
  it('opens with the same key and not with another', () => {
    const key = randomBytes(32);
    const sealed = sealBackup(Buffer.from('PGDMP invented dump'), key);
    expect(sealed.includes(Buffer.from('invented'))).toBe(false);
    expect(openBackup(sealed, key).toString()).toBe('PGDMP invented dump');
    expect(() => openBackup(sealed, randomBytes(32))).toThrow(/key does not fit/);
  });

  it('refuses an altered or foreign file', () => {
    const key = randomBytes(32);
    const sealed = sealBackup(Buffer.from('x'.repeat(100)), key);
    sealed[40] = (sealed[40] ?? 0) ^ 1;
    expect(() => openBackup(sealed, key)).toThrow(BackupError);
    expect(() => openBackup(Buffer.from('not a backup at all, just text'), key)).toThrow(
      /not a SolarHR backup/,
    );
  });

  it('names a key without revealing it, and checks its shape', () => {
    const key = randomBytes(32);
    expect(keyFingerprint(key)).toMatch(/^[0-9a-f]{8}$/);
    expect(keyFingerprint(key)).not.toBe(keyFingerprint(randomBytes(32)));
    expect(() => parseBackupKey(undefined)).toThrow(/No backup key/);
    expect(() => parseBackupKey(Buffer.from('short').toString('base64'))).toThrow(/32 bytes/);
    expect(parseBackupKey(key.toString('base64')).equals(key)).toBe(true);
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
  it('keeps the prefix constant', () => {
    expect(BACKUP_PREFIX).toBe('backups/');
  });
});
