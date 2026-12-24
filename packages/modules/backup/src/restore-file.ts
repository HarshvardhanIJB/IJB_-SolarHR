import { createReadStream } from 'node:fs';
import pg from 'pg';
import { BackupError } from './errors';
import { pgEnvFor, restoreFailureText, runTool, type PgTools } from './pg-tools';
import { openStream, type BackupKeyring } from './seal';

/*
 * Restores a downloaded `dump.shrbak` into an EMPTY database on any PostgreSQL 17 server, with this
 * repository and the key alone (the day the site itself is gone). A dump holds no roles, but its
 * grants, row-level-security policies and default privileges name them, so a fresh server needs them
 * first: the application role (as migration 0001 makes it), a member of it for the connecting user, and
 * a role of the name the old site connected as (recorded in the manifest as `ownerRole`). Nothing here
 * touches any database but the target it is given.
 */

const ROLE = /^[A-Za-z0-9_-]{1,63}$/;
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

export async function restoreSealedFile(options: {
  file: string;
  targetUrl: string;
  keyring: BackupKeyring;
  tools: PgTools;
  ownerRole?: string | undefined;
}): Promise<void> {
  const client = new pg.Client({ connectionString: options.targetUrl });
  client.on('error', () => undefined);
  await client.connect();
  try {
    const tables = await client.query(
      "select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast') and c.relkind in ('r', 'p')",
    );
    if (Number(tables.rows[0]?.n) > 0) {
      throw new BackupError(
        'scratch_failed',
        'That database is not empty. Make a new, empty database and give its address.',
      );
    }
    await client.query(`do $$
      begin
        if not exists (select 1 from pg_roles where rolname = 'solarhr_app') then
          create role solarhr_app nologin nosuperuser nocreatedb nocreaterole nobypassrls;
        end if;
        if not pg_has_role(current_user, 'solarhr_app', 'member') then
          execute format('grant solarhr_app to %I', current_user);
        end if;
      end $$`);
    if (options.ownerRole && ROLE.test(options.ownerRole)) {
      const exists = await client.query('select 1 from pg_roles where rolname = $1', [
        options.ownerRole,
      ]);
      if (exists.rowCount === 0)
        await client.query(`create role ${quote(options.ownerRole)} nologin`);
    }
  } finally {
    await client.end();
  }
  // Read, opened and fed to pg_restore a chunk at a time: the plain dump is never written to disk or held whole.
  const result = await runTool(
    options.tools.restore,
    [
      '--no-owner',
      '--exit-on-error',
      '--dbname',
      new URL(options.targetUrl).pathname.replace(/^\//, ''),
    ],
    pgEnvFor(options.targetUrl),
    {
      stdinStream: openStream(
        createReadStream(options.file) as AsyncIterable<Buffer>,
        options.keyring,
      ),
    },
  );
  if (result.code !== 0) throw new BackupError('restore_failed', restoreFailureText(result.stderr));
}
