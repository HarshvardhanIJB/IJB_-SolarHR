import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

/*
 * The test clock files. The web server reads "now" for attendance, leave, period close, payroll and
 * expenses from files in the temp folder (outside production), and every group of a run shares them.
 * A group that pins one records first what it held, or that there was no file, and puts exactly that
 * back at its end, so no later group, and no later run, starts on a date a group left behind. The
 * record sits in the group's own `.auth` folder (git-ignored), one per clock file: the first pin of a
 * run records, later pins of the same group do not overwrite it, and restoring forgets it.
 */

interface Saved {
  existed: boolean;
  content: string;
}

const savedAt = (dir: string, file: string): string => join(dir, `${basename(file)}.saved.json`);

/** Records what `file` holds (or that it does not exist), unless this group already did. */
export function rememberClockFile(file: string, dir: string): void {
  const record = savedAt(dir, file);
  if (existsSync(record)) return;
  const existed = existsSync(file);
  const saved: Saved = { existed, content: existed ? readFileSync(file, 'utf8') : '' };
  mkdirSync(dir, { recursive: true });
  writeFileSync(record, JSON.stringify(saved));
}

/** Writes `value` to the clock file, after remembering what it held. */
export function pinClockFile(file: string, dir: string, value: string): void {
  rememberClockFile(file, dir);
  writeFileSync(file, value);
}

/** Removes the clock file (the real clock applies), after remembering what it held. */
export function unpinClockFile(file: string, dir: string): void {
  rememberClockFile(file, dir);
  rmSync(file, { force: true });
}

/**
 * Puts back exactly what was remembered, or removes the file when there was none, and forgets the
 * record. Does nothing when this group recorded nothing.
 */
export function restoreClockFile(file: string, dir: string): void {
  const record = savedAt(dir, file);
  if (!existsSync(record)) return;
  const saved = JSON.parse(readFileSync(record, 'utf8')) as Saved;
  if (saved.existed) writeFileSync(file, saved.content);
  else rmSync(file, { force: true });
  rmSync(record, { force: true });
}
