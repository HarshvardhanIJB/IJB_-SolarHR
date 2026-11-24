import '../../../scripts/assert-node.mjs';
import { exitOnBadConfig, getEnv, stopProcess } from '@solarhr/core';
import { isConnectionError } from '@solarhr/db';
import { waitForDatabase } from './db-wait';
import { waitForDemoMarker } from './demo-wait';
import { createActivityGate } from './quiet';
import { startRuntime } from './runtime';
import { createWakeServer } from './wake-server';

async function main(): Promise<void> {
  // A missing or malformed variable: one plain block naming it, then exit non-zero (no stack trace).
  exitOnBadConfig('worker');
  const env = getEnv();

  // The database may still be waking from sleep: wait for it (a refused or timed-out connect is tried
  // again for about 90 s) instead of failing; if it never answers, exit so the host restarts us.
  try {
    await waitForDatabase(env.DATABASE_URL);
  } catch (error) {
    stopProcess(
      isConnectionError(error)
        ? '[worker] stopping: the database did not answer for 90 seconds. The host restarts this service; if it keeps happening, check that the Postgres service is deployed and awake.'
        : `[worker] stopping: the database check failed (${(error as { code?: string }).code ?? (error as { name?: string }).name ?? 'error'}). Check DATABASE_URL.`,
    );
  }

  // Demo mode needs a marked demo database. On a first deploy the release step may not have run yet:
  // wait for it (nothing starts meanwhile) instead of exiting and being restarted in a loop.
  if (env.DEMO_MODE) await waitForDemoMarker(env.DATABASE_URL);

  if (!env.QUIET_WHEN_IDLE) {
    // Normal behaviour: queues and sweeps run for as long as the process does.
    const runtime = await startRuntime({ env, quiet: false });
    const shutdown = async (signal: string) => {
      console.info(`[worker] ${signal} received, stopping`);
      await runtime.stop();
      process.exit(0);
    };
    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
    return;
  }

  // Quiet when idle: run only while the web app says someone is here.
  const gate = createActivityGate({
    idleMs: env.QUIET_IDLE_MINUTES * 60_000,
    // A wake can arrive while the database is still waking too: wait for it (up to 30 s) first.
    start: async () => {
      await waitForDatabase(env.DATABASE_URL, { totalMs: 30_000 });
      return startRuntime({ env, quiet: true });
    },
  });
  const server = createWakeServer({
    token: env.WORKER_WAKE_TOKEN ?? '',
    touch: (reason) => gate.touch(reason),
    state: gate.state,
  });
  await new Promise<void>((resolve) => server.listen(env.WORKER_PORT, resolve));
  console.info(
    `[worker] quiet mode: listening on :${env.WORKER_PORT}, idle stop after ${env.QUIET_IDLE_MINUTES} min`,
  );
  // The container was started by a deploy or by traffic: work until the idle time passes.
  await gate.touch('boot');

  const shutdown = async (signal: string) => {
    console.info(`[worker] ${signal} received, stopping`);
    server.close();
    await gate.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('[worker] failed to start:', error);
  process.exit(1);
});
