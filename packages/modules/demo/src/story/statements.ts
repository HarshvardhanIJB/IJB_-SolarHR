import pg from 'pg';

/*
 * Counts the statements sent to the database by this process (every `query` on a connection, begin
 * and commit included), the way the home page's query budget does. Unlike seconds, the count does not
 * depend on the machine. Switched on by the tests that release on a fixed day (release-on.ts, through
 * DEMO_STORY_STATEMENTS); a hosted release never counts.
 */
export function countStatements(): () => number {
  const original = pg.Client.prototype.query;
  let count = 0;
  pg.Client.prototype.query = function counted(this: pg.Client, ...args: unknown[]) {
    count += 1;
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof original;
  return () => count;
}
