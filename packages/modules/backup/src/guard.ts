import { SCRATCH_PREFIX } from './constants';
import { BackupError } from './errors';

const SCRATCH_NAME = new RegExp(`^${SCRATCH_PREFIX}[a-z0-9_]{1,40}$`);

/** The database name inside a postgres:// address. */
export function databaseNameOf(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
}

export function withDatabaseName(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

/** A fresh scratch name: the fixed prefix, the time and a random suffix. */
export function newScratchName(now: Date, random: string): string {
  const stamp = Math.floor(now.getTime() / 1000);
  return `${SCRATCH_PREFIX}${stamp}_${random
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 8)}`;
}

/**
 * The only door to `DROP DATABASE`: a name passes when it was created by this very run, carries the
 * scratch prefix in plain safe characters, and is not the database in DATABASE_URL.
 */
export function assertDroppable(input: {
  name: string;
  createdThisRun: ReadonlySet<string>;
  liveDatabaseUrl: string;
}): void {
  const { name, createdThisRun, liveDatabaseUrl } = input;
  if (!SCRATCH_NAME.test(name)) {
    throw new BackupError(
      'unsafe_drop',
      'Refusing to drop a database whose name is not a restore-test scratch name.',
    );
  }
  if (name === databaseNameOf(liveDatabaseUrl)) {
    throw new BackupError('unsafe_drop', 'Refusing to drop the database the site is running on.');
  }
  if (!createdThisRun.has(name)) {
    throw new BackupError(
      'unsafe_drop',
      'Refusing to drop a database that this restore test did not create.',
    );
  }
}
