/*
 * Quiet when idle. A host that puts idle services (and their database) to sleep needs the worker
 * to stop talking to the database when nobody is using the site. The web app calls `touch()` (over
 * a small authenticated wake endpoint) whenever someone is here; the worker runs its queues and
 * sweeps for `idleMs` after the last touch, then stops all polling and closes its database
 * connections. The next touch starts it again and it catches up (see runtime.ts). Pure logic, no
 * database: the real start and stop are passed in, so it is tested with fakes.
 */

export interface RuntimeHandle {
  /** Stops all polling and closes every database connection. */
  stop(): Promise<void>;
}

export interface ActivityGateOptions {
  idleMs: number;
  /** Starts queues and sweeps (and catches up). Called when the first touch arrives while stopped. */
  start: (reason: string) => Promise<RuntimeHandle>;
  log?: (line: string) => void;
  now?: () => number;
  /** Injectable timers for tests. */
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface ActivityGate {
  /** Someone is here. Starts the runtime if it is stopped and pushes the stop time back. */
  touch(reason?: string): Promise<'started' | 'extended'>;
  /** 'stopped' only once the last runtime has finished stopping. */
  state(): 'running' | 'stopped';
  /** Stops the runtime now (process shutdown). */
  shutdown(): Promise<void>;
}

export function createActivityGate(options: ActivityGateOptions): ActivityGate {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => console.info(line));
  const setTimer =
    options.setTimer ??
    ((callback: () => void, ms: number) => {
      const handle = setTimeout(callback, ms);
      handle.unref?.();
      return handle;
    });
  const clearTimer = options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as never));

  let handle: RuntimeHandle | undefined;
  // A runtime still stopping holds its connections, so it is not "stopped" yet.
  let stoppingNow = false;
  let lastTouch = 0;
  let timer: unknown;
  // Start and stop never overlap: each waits for the one before it.
  let chain: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const next = chain.then(work, work);
    chain = next.catch(() => undefined);
    return next;
  };

  function arm(): void {
    if (timer !== undefined) clearTimer(timer);
    timer = setTimer(() => void enqueue(check), options.idleMs);
  }

  async function stopCurrent(): Promise<void> {
    const current = handle;
    if (!current) return;
    handle = undefined;
    stoppingNow = true;
    try {
      await current.stop();
    } finally {
      stoppingNow = false;
    }
  }

  async function check(): Promise<void> {
    timer = undefined;
    if (!handle) return;
    const idleFor = now() - lastTouch;
    if (idleFor < options.idleMs) {
      timer = setTimer(() => void enqueue(check), options.idleMs - idleFor);
      return;
    }
    try {
      await stopCurrent();
      log(
        `[worker] quiet: no activity for ${Math.round(options.idleMs / 60_000)} min; polling stopped and database connections closed (the worker and the database can sleep)`,
      );
    } catch (error) {
      log(`[worker] quiet: stop failed (${error instanceof Error ? error.message : 'error'})`);
    }
  }

  return {
    async touch(reason = 'call') {
      lastTouch = now();
      arm();
      return enqueue(async () => {
        if (handle) return 'extended' as const;
        log(`[worker] waking (${reason}): starting queues and catching up`);
        handle = await options.start(reason);
        return 'started' as const;
      });
    },
    state: () => (handle || stoppingNow ? 'running' : 'stopped'),
    async shutdown() {
      if (timer !== undefined) clearTimer(timer);
      timer = undefined;
      await enqueue(stopCurrent);
    },
  };
}
