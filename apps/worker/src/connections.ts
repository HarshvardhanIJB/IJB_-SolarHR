import type { EventEmitter } from 'node:events';
import pg from 'pg';

/*
 * `pg`'s pool says `end()` is done before its sockets have closed, and pg-boss closes its own pool
 * the same way. A stopped worker promises that it holds no database connection (so the database may
 * sleep), so it watches every connection it opens and waits for each to be gone.
 */

/** Long enough for any server to hang up; a stop never hangs on one that does not. */
const GIVE_UP_AFTER_MS = 5_000;

export function connectionWatch(giveUpAfterMs = GIVE_UP_AFTER_MS) {
  const open = new Set<EventEmitter>();
  /** `end` is what a pg client emits once its socket has closed. */
  const watch = (client: EventEmitter) => {
    if (open.has(client)) return;
    open.add(client);
    client.once('end', () => open.delete(client));
  };

  /** For a pool made by a library: pg-boss hands its options on to `pg`'s pool. */
  class Client extends pg.Client {
    constructor(config?: string | pg.ClientConfig) {
      super(config);
      watch(this);
    }
  }

  return {
    watch,
    Client,
    /** Resolves when every watched connection has closed, with the number given up on. */
    async closed(): Promise<number> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all([...open].map((c) => new Promise<void>((done) => c.once('end', () => done())))),
        new Promise<void>((done) => {
          timer = setTimeout(done, giveUpAfterMs);
        }),
      ]);
      clearTimeout(timer);
      return open.size;
    },
  };
}
