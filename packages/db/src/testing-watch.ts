import type pg from 'pg';

/*
 * A watch for test databases: no query may start on a connection that is still answering another.
 * `pg` queues such a query and warns (once per process) that a later major version will not; on a
 * transaction's connection it means two reads of one session were run together. Each connection of
 * the watched pool is wrapped, so a pool's normal use (a connection per query or transaction) never
 * trips it. What it sees is kept and reported when the test database is dropped, rather than thrown
 * from inside the query, where it would leave a transaction half done and hide the cause.
 */

type Query = (...args: unknown[]) => unknown;

function textOf(query: unknown): string {
  const text = typeof query === 'string' ? query : (query as { text?: string } | undefined)?.text;
  // Long enough to reach the table names, which come after a long column list.
  return (text ?? '(unknown query)').replace(/\s+/g, ' ').slice(0, 600);
}

/** The project's own frames of the current stack, to say who started the query. */
function callers(): string {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 60;
  const stack = new Error().stack ?? '';
  Error.stackTraceLimit = limit;
  return stack
    .split('\n')
    .filter((line) => /\/(packages|apps)\//.test(line))
    .filter((line) => !line.includes('node_modules') && !line.includes('testing-watch'))
    .slice(0, 4)
    .map((line) => line.trim())
    .join(' < ');
}

/** Watches every connection the pool opens from now on; returns what overlapped. */
export function watchOverlappingQueries(pool: pg.Pool): () => readonly string[] {
  const overlaps: string[] = [];
  pool.on('connect', (client) => {
    const connection = client as unknown as { query: Query };
    // Looked up at each call, not kept: a test that patches `pg.Client.prototype.query` to count or
    // watch queries must still see them.
    const prototype = Object.getPrototypeOf(connection) as { query: Query };
    // The queries sent and not yet answered, oldest first.
    const running: string[] = [];
    // The pool listens for errors of an idle client only until it removes the client; a backend that
    // the server ends after that (the database being dropped) would then be an uncaught exception.
    // The server ending a client that is idle ('terminating connection due to administrator
    // command') is expected at the drop and is ignored here; any other error, or one while a query is
    // running, is recorded and reported when the test database is dropped, never swallowed.
    client.on('error', (error: Error & { code?: string }) => {
      if (running.length === 0 && error.code === '57P01') return;
      overlaps.push(
        `connection error ${error.code ?? ''}: ${error.message}${
          running[0] === undefined ? '' : `\n    while answering: ${running[0]}`
        }`,
      );
    });
    connection.query = function watched(this: unknown, ...args: unknown[]) {
      const text = textOf(args[0]);
      const busyWith = running[0];
      if (busyWith !== undefined) {
        // A lazy query is sent from a microtask, so the stack may name no caller: both texts do.
        overlaps.push(`${text}\n    while answering: ${busyWith}\n    from: ${callers() || '?'}`);
      }
      running.push(text);
      const done = () => {
        running.shift();
      };
      // A query the driver refuses on the spot was never sent: it is not left counted as running.
      const send = (): unknown => {
        try {
          return prototype.query.apply(this, args);
        } catch (error) {
          done();
          throw error;
        }
      };
      const last = args.at(-1);
      if (typeof last === 'function') {
        args[args.length - 1] = (...result: unknown[]) => {
          done();
          (last as Query)(...result);
        };
        return send();
      }
      const result = send();
      const promise = result as Partial<PromiseLike<unknown>> | undefined;
      // A submittable (a cursor or a stream) is handed back as it is: it cannot be followed.
      if (typeof promise?.then === 'function') void promise.then(done, done);
      else done();
      return result;
    };
  });
  return () => overlaps;
}
