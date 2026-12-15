import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  pinClockFile,
  rememberClockFile,
  restoreClockFile,
  unpinClockFile,
} from '../../e2e/shared/clock-files';

/* The browser tests' clock files are put back exactly as a group found them (e2e/shared/clock-files.ts). */

describe('test clock files', () => {
  let folder: string;
  let clock: string;
  let auth: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'clock-files-'));
    clock = join(folder, 'solarhr-e2e-test-clock-1.txt');
    auth = join(folder, 'auth');
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('removes a file that did not exist before the pin', () => {
    pinClockFile(clock, auth, '2031-07-28T04:30:00.000Z');
    expect(readFileSync(clock, 'utf8')).toBe('2031-07-28T04:30:00.000Z');
    restoreClockFile(clock, auth);
    expect(existsSync(clock)).toBe(false);
  });

  it('puts back the content of a file that existed, whatever pinned it in between', () => {
    writeFileSync(clock, '2026-11-19T06:00:00.000Z');
    pinClockFile(clock, auth, '2030-03-14T06:00:00.000Z');
    pinClockFile(clock, auth, '2030-03-15T06:00:00.000Z');
    restoreClockFile(clock, auth);
    expect(readFileSync(clock, 'utf8')).toBe('2026-11-19T06:00:00.000Z');
  });

  it('keeps the first record when the same group pins again, and forgets it once restored', () => {
    pinClockFile(clock, auth, 'a');
    pinClockFile(clock, auth, 'b');
    restoreClockFile(clock, auth);
    expect(existsSync(clock)).toBe(false);
    // A second restore, or a restore with no record, changes nothing.
    writeFileSync(clock, 'later');
    restoreClockFile(clock, auth);
    expect(readFileSync(clock, 'utf8')).toBe('later');
  });

  it('removing a clock file is put back the same way', () => {
    writeFileSync(clock, 'before');
    unpinClockFile(clock, auth);
    expect(existsSync(clock)).toBe(false);
    restoreClockFile(clock, auth);
    expect(readFileSync(clock, 'utf8')).toBe('before');
  });

  it('keeps one record per clock file', () => {
    const other = join(folder, 'solarhr-e2e-other-clock-1.txt');
    writeFileSync(other, 'other before');
    rememberClockFile(other, auth);
    pinClockFile(clock, auth, 'x');
    restoreClockFile(clock, auth);
    expect(readFileSync(other, 'utf8')).toBe('other before');
    writeFileSync(other, 'changed');
    restoreClockFile(other, auth);
    expect(readFileSync(other, 'utf8')).toBe('other before');
  });
});
