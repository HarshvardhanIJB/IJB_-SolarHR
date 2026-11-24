import '../../../scripts/assert-node.mjs';
import { exitOnBadConfig, getEnv } from '@solarhr/core';
import { waitForDemoMarker } from './demo-wait';
import { createActivityGate } from './quiet';
import { startRuntime } from './runtime';
import { createWakeServer } from './wake-server';

async function main(): Promise<void> {
  // A missing or malformed variable: one plain block naming it, then exit non-zero (no stack trace).
  exitOnBadConfig('worker');
  const env = getEnv();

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
    start: () => startRuntime({ env, quiet: true }),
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
