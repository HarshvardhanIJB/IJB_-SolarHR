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
  return (text ?? '(unknown query)').replace(/\s+/g, ' ').slice(0, 140);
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
    const original = connection.query;
    let running = 0;
    connection.query = function watched(this: unknown, ...args: unknown[]) {
      if (running > 0) overlaps.push(`${textOf(args[0])} [${callers()}]`);
      running += 1;
      const done = () => {
        running -= 1;
      };
      const last = args.at(-1);
      if (typeof last === 'function') {
        args[args.length - 1] = (...result: unknown[]) => {
          done();
          (last as Query)(...result);
        };
        return original.apply(this, args);
      }
      const result = original.apply(this, args);
      const promise = result as Partial<PromiseLike<unknown>> | undefined;
      // A submittable (a cursor or a stream) is handed back as it is: it cannot be followed.
      if (typeof promise?.then === 'function') void promise.then(done, done);
      else done();
      return result;
    };
  });
  return () => overlaps;
}
