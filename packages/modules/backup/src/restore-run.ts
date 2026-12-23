import { readFileSync } from 'node:fs';
import { restoreSealedFile } from './restore-file';
import { locateTools } from './pg-tools';
import { parseBackupKeyring } from './seal';

/*
 * The day the site itself is gone: decrypts a downloaded `dump.shrbak` with the backup key and restores
 * it into an EMPTY PostgreSQL 17 database that you made, with this repository and the key alone (no
 * running site, no worker). The target address, which holds a password, is read from the environment,
 * never from the command line. It refuses a database that already holds tables. It makes the
 * application role the dump's grants need, and a role of the old site's connecting name when the
 * manifest (the optional second argument) says what it was.
 *
 *   BACKUP_ENCRYPTION_KEY='k1:…' RESTORE_TARGET_URL='postgres://…/empty_database' \
 *     pnpm --filter @solarhr/module-backup restore-backup <dump.shrbak> [manifest.json]
 *
 * Needs the PostgreSQL 17 client tools (pg_restore on the PATH, or PG_BIN_DIR). docs/DEPLOY.md has the steps around it.
 */
const [input, manifestFile] = process.argv.slice(2);
const target = process.env['RESTORE_TARGET_URL'] ?? '';
if (!input || !/^postgres(ql)?:\/\//.test(target)) {
  console.error(
    'Usage: restore-backup <dump.shrbak> [manifest.json]   (BACKUP_ENCRYPTION_KEY and RESTORE_TARGET_URL in the environment)',
  );
  process.exit(2);
}
try {
  const ownerRole = manifestFile
    ? (JSON.parse(readFileSync(manifestFile, 'utf8')) as { ownerRole?: string }).ownerRole
    : undefined;
  await restoreSealedFile({
    file: input,
    targetUrl: target,
    keyring: parseBackupKeyring(process.env['BACKUP_ENCRYPTION_KEY']),
    tools: locateTools(process.env['PG_BIN_DIR']),
    ownerRole,
  });
  console.info(
    'Restored. Check the migration level and a few counts against manifest.json before using it.',
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Could not restore the backup.');
  process.exit(1);
}
