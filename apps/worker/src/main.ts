import '../../../scripts/assert-node.mjs';
import { getEnv } from '@solarhr/core';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { createDb } from '@solarhr/db';
import { extractionConfigFrom } from '@solarhr/module-recruitment';
import { createClaudeResumeExtractor } from '@solarhr/module-recruitment/extraction/claude';
import { PgBoss } from 'pg-boss';
import { registerJobs, stopJobTimers } from './jobs';

async function main(): Promise<void> {
  const env = getEnv();
  const boss = new PgBoss(env.DATABASE_URL);
  boss.on('error', (error) => console.error('[worker] pg-boss error:', error));

  const client = createDb(env.DATABASE_URL, { max: 5 });

  await boss.start();
  // The browser starts on the first PDF; every other job needs none.
  const renderer = createChromiumPdfRenderer();
  // The key and model come from the environment only. Without a key, queued resume extractions are
  // marked skipped and the screens say extraction is not set up.
  const extraction = extractionConfigFrom(process.env);
  await registerJobs(boss, {
    db: client.db,
    renderer,
    pdfRenderPollMs: 5_000,
    resumeExtractor: extraction.apiKey ? createClaudeResumeExtractor(extraction) : null,
    extractionPollMs: 5_000,
    offersLetterPollMs: 5_000,
    onboardingFormPollMs: 5_000,
    joiningPollMs: 5_000,
    payrollRunPollMs: 3_000,
  });
  console.info(
    '[worker] ready: pg-boss started; health, approvals, notification, document, e-sign and PDF jobs registered',
  );

  const shutdown = async (signal: string) => {
    console.info(`[worker] ${signal} received, stopping`);
    stopJobTimers();
    await boss.stop();
    await renderer.close();
    await client.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('[worker] failed to start:', error);
  process.exit(1);
});
