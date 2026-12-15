# Home: one query at a time on a transaction's connection

`Promise.all` over reads on one `ScopedSession` sent two queries to one `pg` client at once; `pg` warns (`client.query()` while executing) and a later major refuses it. In `packages/modules/home/src` every such read is now awaited in turn, on the same client and transaction: `access.ts`, `team.ts`, `organisation.ts`, `home.ts` (seven places), `facts.ts`, `inbox.ts`. Same queries, results and order.

**Not covered here:** home's screens call reads of other modules that still run together (directory list and scope, leave balances and requests, team subjects, rule book, team grid, periods and verification). Navigation is clean; the screens are not until `claude/sequential-queries-everywhere` lands.

**Guard:** `home/src/one-connection.int.test.ts` watches `pg.Client.prototype.query` around each entry point and fails when a query starts on a busy connection; the process warning is checked too, but `pg` raises it only once per process.

**When a read throws** (`settle` swallows only `DomainError`):

- A `DomainError` inside `settle` leaves that part out and the next read runs, as before.
- Any other error, or a `DomainError` outside `settle`, fails the whole call as before. Reads listed after it no longer run; before, they were already sent. Their writes (periods created on first need) rolled back with the transaction either way, and nothing now runs on the connection after the rollback.
- If two reads would fail, the first in the list is reported, not the first to answer.
- Per place: `access.ts` (team check, person, inbox count), `facts.ts` (two batch reads), `team.ts` (six parts) and the `loadHome` parts: all behind `settle` but the person query, so only an unexpected error stops later ones. `organisation.ts`: the public openings read (pool connection, read only) is no longer started when the directory read fails unexpectedly. `home.ts` leave, holidays, assets and moves, organisation part: the first read's failure now stops the second; the part fails or is left out exactly as before. `inbox.ts` delegate search: a refused directory list now stops the staff query; the call fails as before.

**Response time (reasoned, not measured):** `pg` already queued these on the one client, so database time is the same sum; the gap between one answer and the next query is new. The organisation screen's public openings used a pool connection and overlapped; they now add their own time.
