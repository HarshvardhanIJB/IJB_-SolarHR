import { readFileSync, writeFileSync } from 'node:fs';
import { openBackup, parseBackupKeyring } from './seal';

/*
 * For a person restoring by hand (docs/DEPLOY.md, "Restoring"): opens a downloaded `dump.shrbak` with
 * the site's backup key and writes the plain PostgreSQL dump that pg_restore reads. The key is read
 * from the environment only; nothing is printed but the size written.
 *
 *   BACKUP_ENCRYPTION_KEY=... pnpm --filter @solarhr/module-backup open-backup <dump.shrbak> <out.dump>
 */
const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error(
    'Usage: open-backup <dump.shrbak> <out.dump>   (BACKUP_ENCRYPTION_KEY in the environment)',
  );
  process.exit(2);
}
try {
  const plain = openBackup(
    readFileSync(input),
    parseBackupKeyring(process.env['BACKUP_ENCRYPTION_KEY']),
  );
  writeFileSync(output, plain, { mode: 0o600 });
  console.info(`Wrote ${plain.length} bytes to ${output}.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Could not open the backup.');
  process.exit(1);
}
