import { createReadStream } from 'node:fs';
import pg from 'pg';
import { locateTools, pgEnvFor, runTool, scrubToolText } from './pg-tools';
import { openStream, parseBackupKeyring } from './seal';

/*
 * The day the site itself is gone: decrypts a downloaded `dump.shrbak` with the backup key and restores
 * it into an EMPTY PostgreSQL database that you made, with this repository and the key alone (no
 * running site, no worker). It refuses a database that already holds tables, and it never touches the
 * address in DATABASE_URL: the target is the second argument and nothing else.
 *
 *   BACKUP_ENCRYPTION_KEY=... pnpm --filter @solarhr/module-backup restore-backup <dump.shrbak> <empty-database-url>
 *
 * Needs the PostgreSQL 17 client tools (pg_restore on the PATH, or PG_BIN_DIR). docs/DEPLOY.md has the steps around it.
 */
const [input, target] = process.argv.slice(2);
if (!input || !target || !/^postgres(ql)?:\/\//.test(target)) {
  console.error(
    'Usage: restore-backup <dump.shrbak> <postgres://…/empty-database>   (BACKUP_ENCRYPTION_KEY in the environment)',
  );
  process.exit(2);
}
try {
  // Read, opened and fed to pg_restore a chunk at a time: the plain dump is never written to disk or held whole.
  const keyring = parseBackupKeyring(process.env['BACKUP_ENCRYPTION_KEY']);
  const client = new pg.Client({ connectionString: target });
  await client.connect();
  try {
    const tables = await client.query(
      "select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast') and c.relkind in ('r', 'p')",
    );
    if (Number(tables.rows[0]?.n) > 0) {
      console.error('That database is not empty. Make a new, empty database and give its address.');
      process.exit(1);
    }
  } finally {
    await client.end();
  }
  const tools = locateTools(process.env['PG_BIN_DIR']);
  const result = await runTool(
    tools.restore,
    ['--no-owner', '--exit-on-error', '--dbname', new URL(target).pathname.replace(/^\//, '')],
    pgEnvFor(target),
    { stdinStream: openStream(createReadStream(input) as AsyncIterable<Buffer>, keyring) },
  );
  if (result.code !== 0) {
    console.error(`pg_restore failed: ${scrubToolText(result.stderr)}`);
    process.exit(1);
  }
  console.info(
    'Restored. Check the migration level and a few counts against manifest.json before using it.',
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Could not restore the backup.');
  process.exit(1);
}
