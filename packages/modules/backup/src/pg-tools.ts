import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { BackupError } from './errors';

/*
 * pg_dump and pg_restore run as child processes. The connection is handed over in PG* environment
 * variables (never on the command line, where a process list would show the password), and what a
 * tool printed is cut down and scrubbed before it goes into an error.
 */

export interface PgTools {
  dump: string;
  restore: string;
}

/** PG* variables for one postgres:// address. */
/** Environment variables for a child process. */
export type ChildEnv = Record<string, string | undefined>;

export function pgEnvFor(url: string): ChildEnv {
  const parsed = new URL(url);
  const env: ChildEnv = {
    PGHOST: parsed.hostname,
    PGPORT: parsed.port || '5432',
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
    PGDATABASE: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
  };
  const ssl = parsed.searchParams.get('sslmode');
  if (ssl) env['PGSSLMODE'] = ssl;
  return env;
}

/** Where the tools are: PG_BIN_DIR, the Debian PostgreSQL 17 folder, or the PATH. */
export function locateTools(binDir?: string): PgTools {
  const dirs = [binDir, '/usr/lib/postgresql/17/bin'].filter((d): d is string => Boolean(d));
  for (const dir of dirs) {
    if (existsSync(join(dir, 'pg_dump')) && existsSync(join(dir, 'pg_restore'))) {
      return { dump: join(dir, 'pg_dump'), restore: join(dir, 'pg_restore') };
    }
  }
  return { dump: 'pg_dump', restore: 'pg_restore' };
}

/** Removes anything address-shaped and shortens, so an error text is safe to store and show. */
export function scrubToolText(text: string): string {
  return text
    .split('\n')
    .filter((line) => !UNSAFE_LINE.test(line))
    .join('\n')
    .replace(/postgres(ql)?:\/\/\S+/gi, '[address]')
    .replace(/password[^\n]*/gi, '[password line]')
    .trim()
    .slice(-400);
}

/** Lines of tool output that can carry a row's values (a failed COPY prints them in CONTEXT and DETAIL). */
const UNSAFE_LINE = /^\s*(CONTEXT|DETAIL|HINT|QUERY|STATEMENT|Command was)\b/i;

/**
 * What is stored and shown when pg_restore fails: a fixed sentence and, at most, the kind and name of
 * the object it stopped at (a table, a constraint), never the tool's own text: that can hold names,
 * e-mails or phone numbers from the rows.
 */
export function restoreFailureText(stderr: string): string {
  const role = /role "([A-Za-z0-9_-]{1,63})" does not exist/.exec(stderr);
  if (role)
    return `The dump did not restore: the database role "${role[1]}" does not exist on this server.`;
  const toc =
    /Error from TOC entry \d+; \d+ \d+ ([A-Z][A-Z ]*?) ([A-Za-z0-9_."-]{1,100})(?: |;|$)/m.exec(
      stderr,
    );
  if (toc)
    return `The dump did not restore: pg_restore stopped at ${toc[1]!.toLowerCase()} ${toc[2]}.`;
  const copy = /COPY failed for table "([A-Za-z0-9_]{1,63})"/.exec(stderr);
  if (copy) return `The dump did not restore: pg_restore stopped at the data of table ${copy[1]}.`;
  return 'The dump did not restore: pg_restore stopped (its own text is not kept, because it can hold values from the rows).';
}

export interface ToolResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ToolOptions {
  /**
   * Takes the tool's standard output as it arrives (a dump goes straight to the sealer and the upload,
   * never to disk). The tool is paused while a call is pending, so memory stays bounded.
   */
  onStdout?: (chunk: Buffer) => void | Promise<void>;
  /**
   * Fed to the tool's standard input as it is produced, with back-pressure (a restore reads the opened
   * dump from here, never from disk). If the stream throws, the tool is killed and the call fails with
   * that error: a cut stream never counts as a good restore.
   */
  stdinStream?: AsyncIterable<Buffer>;
}

export function runTool(
  bin: string,
  args: string[],
  env: ChildEnv = {},
  options: ToolOptions = {},
): Promise<ToolResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      env: { PATH: process.env['PATH'] ?? '', ...env } as unknown as NodeJS.ProcessEnv,
      stdio: [options.stdinStream ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let failure: unknown;
    let chain: Promise<void> = Promise.resolve();
    child.stdout!.on('data', (chunk: Buffer) => {
      if (failure !== undefined) return;
      if (!options.onStdout) {
        stdout = (stdout + chunk).slice(-4000);
        return;
      }
      child.stdout!.pause();
      chain = chain
        .then(() => options.onStdout!(chunk))
        .then(
          () => {
            child.stdout!.resume();
          },
          (error: unknown) => {
            failure ??= error;
            child.kill('SIGKILL');
            // Not left paused: the rest of its output is read and thrown away until it closes.
            child.stdout!.resume();
          },
        );
    });
    child.stderr!.on('data', (chunk: Buffer) => (stderr = (stderr + chunk).slice(-4000)));
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        reject(
          new BackupError(
            'tool_missing',
            `${bin.split('/').pop()} is not installed on this machine (the worker image carries PostgreSQL 17 client tools).`,
          ),
        );
      } else {
        reject(new BackupError('dump_failed', scrubToolText(String(error.message))));
      }
    });
    child.on('close', (code) => {
      void chain.then(() => {
        if (failure !== undefined) reject(failure);
        else resolve({ code: code ?? 1, stdout, stderr });
      });
    });
    if (options.stdinStream) {
      const input = child.stdin!;
      input.on('error', () => undefined); // the tool may stop reading when it fails; its exit code says why
      void (async () => {
        try {
          for await (const chunk of options.stdinStream!) {
            if (!input.write(chunk)) {
              await new Promise<void>((done) => {
                input.once('drain', () => done());
                input.once('close', () => done());
              });
            }
          }
          input.end();
        } catch (error) {
          failure ??= error;
          child.kill('SIGKILL');
        }
      })();
    }
  });
}

/** The major version a client tool reports, e.g. 17 for "pg_dump (PostgreSQL) 17.2". */
export async function toolMajor(bin: string): Promise<number> {
  const result = await runTool(bin, ['--version']);
  const match = /(\d+)(?:\.\d+)*/.exec(result.stdout);
  if (!match) throw new BackupError('tool_version', 'Could not read the version of pg_dump.');
  return Number(match[1]);
}

/** A client older than the server refuses to dump it; say so in words before trying. */
export async function assertToolsFit(tools: PgTools, serverMajor: number): Promise<void> {
  const client = await toolMajor(tools.dump);
  if (client < serverMajor) {
    throw new BackupError(
      'tool_version',
      `pg_dump is version ${client} but the database server is version ${serverMajor}. A client at least as new as the server is needed (set PG_BIN_DIR to a PostgreSQL ${serverMajor} bin folder).`,
    );
  }
}
