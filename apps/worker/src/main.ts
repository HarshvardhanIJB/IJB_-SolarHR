import '../../../scripts/assert-node.mjs';
import { getEnv } from '@solarhr/core';
import { PgBoss } from 'pg-boss';
import { registerJobs } from './jobs';

async function main(): Promise<void> {
  const env = getEnv();
  const boss = new PgBoss(env.DATABASE_URL);
  boss.on('error', (error) => console.error('[worker] pg-boss error:', error));

  await boss.start();
  await registerJobs(boss);
  console.info('[worker] ready: pg-boss started, health job registered');

  const shutdown = async (signal: string) => {
    console.info(`[worker] ${signal} received, stopping`);
    await boss.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('[worker] failed to start:', error);
  process.exit(1);
});
