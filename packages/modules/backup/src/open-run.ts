import { createReadStream, createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { openStream, parseBackupKeyring } from './seal';

/*
 * For a person restoring by hand (docs/DEPLOY.md, "Restoring"): opens a downloaded `dump.shrbak` with
 * the site's backup key and writes the plain PostgreSQL dump that pg_restore reads, a chunk at a time.
 * The key is read from the environment only; nothing is printed but the size written.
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
  const keyring = parseBackupKeyring(process.env['BACKUP_ENCRYPTION_KEY']);
  const out = createWriteStream(output, { mode: 0o600 });
  let written = 0;
  for await (const chunk of openStream(createReadStream(input) as AsyncIterable<Buffer>, keyring)) {
    written += chunk.length;
    if (!out.write(chunk)) await once(out, 'drain');
  }
  out.end();
  await once(out, 'finish');
  console.info(`Wrote ${written} bytes to ${output}.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Could not open the backup.');
  process.exit(1);
}
