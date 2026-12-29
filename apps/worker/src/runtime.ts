import type { Env } from '@solarhr/core';
import {
  assertDemoDatabase,
  calendarSetup,
  calendarWriterFrom,
  createDevOutboxSender,
  registerChannelSender,
  registerConfiguredSenders,
} from '@solarhr/core';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import type { PdfRenderer } from '@solarhr/core/templates';
import { createDb } from '@solarhr/db';
import { readerConfigFrom } from '@solarhr/module-expenses';
import { createClaudeBillReader } from '@solarhr/module-expenses/reader/claude';
import { extractionConfigFrom } from '@solarhr/module-recruitment';
import { createClaudeResumeExtractor } from '@solarhr/module-recruitment/extraction/claude';
import { PgBoss } from 'pg-boss';
import { connectionWatch } from './connections';
import { registerJobs, stopJobTimers } from './jobs';
import type { RuntimeHandle } from './quiet';

/**
 * Chromium flags for a container with a small memory limit and no user namespaces: no sandbox
 * (the container is the sandbox), no GPU, shared memory on disk, one renderer process.
 */
export const CONTAINER_BROWSER_ARGS = [
  '--no-sandbox',
  '--disable-gpu',
  '--disable-software-rasterizer',
  '--disable-dev-shm-usage',
  // One browser process instead of a browser, a zygote and a renderer: the PDF is made from a page
  // with no script and no network, so there is nothing to isolate and the memory matters more.
  '--single-process',
  '--no-zygote',
  '--disable-site-isolation-trials',
  '--disable-features=site-per-process,IsolateOrigins,Translate',
  '--disable-extensions',
  '--disable-background-networking',
  '--mute-audio',
  '--js-flags=--max-old-space-size=128',
];

export interface RuntimeOptions {
  env: Env;
  /** Close the browser after each render and use small-container browser flags. */
  quiet: boolean;
  /** Test hook: a renderer to use instead of Chromium. */
  renderer?: PdfRenderer & { close(): Promise<void> };
}

/**
 * Sends one run of every scheduled queue. A worker that was asleep missed its cron ticks (pg-boss
 * does not replay them), so on waking each sweep runs once now. Every sweep takes the time as an
 * argument and is idempotent, so running them all is harmless and each does whatever fell due.
 */
export async function catchUp(boss: PgBoss): Promise<string[]> {
  const queues = [...new Set((await boss.getSchedules()).map((schedule) => schedule.name))];
  for (const name of queues) {
    // Queues that coalesce ("stately") keep at most one waiting run, so a repeat is absorbed.
    await boss.send(name, {}).catch(() => undefined);
  }
  return queues;
}

/** Starts pg-boss and every queue, worker and schedule. `stop()` closes everything it opened. */
export async function startRuntime(options: RuntimeOptions): Promise<RuntimeHandle> {
  const { env, quiet } = options;
  const connections = connectionWatch();
  const boss = new PgBoss({
    connectionString: env.DATABASE_URL,
    max: 4,
    // Not in pg-boss's own option types; it reaches pg's pool, so its connections are watched too.
    ...({ Client: connections.Client } as object),
  });
  boss.on('error', (error) => console.error('[worker] pg-boss error:', error));
  const client = createDb(env.DATABASE_URL, {
    max: 5,
    // A database waking from sleep needs longer than the default 3 s to accept a connection.
    ...(quiet ? { connectionTimeoutMillis: 30_000 } : {}),
  });
  client.pool.on('connect', connections.watch);

  const renderer =
    options.renderer ??
    // The browser starts on the first PDF; with the quiet switch it is also closed after each one.
    createChromiumPdfRenderer(
      quiet ? { args: CONTAINER_BROWSER_ARGS, closeWhenIdle: true } : undefined,
    );

  try {
    // The demo interlock: demo behaviour (in-memory senders) only on a database marked as a demo.
    if (env.DEMO_MODE) await assertDemoDatabase(client.db);
    await boss.start();
    // Demo deployment: nothing leaves the system. Email, SMS and WhatsApp deliveries are "sent" to
    // an in-memory outbox, and resumes are not read by an outside service.
    if (env.DEMO_MODE) {
      for (const channel of ['email', 'sms', 'whatsapp'] as const) {
        registerChannelSender(createDevOutboxSender(channel));
      }
    } else {
      // Real senders, only for the channels whose variables are set (docs/DEPLOY.md). Names only
      // are logged, never a setting's value.
      const ready = registerConfiguredSenders(env);
      console.info(`[worker] message channels set up: ${ready.join(', ') || 'none'}`);
    }
    // The key and model come from the environment only. Without a key, queued resume extractions
    // are marked skipped and the screens say extraction is not set up.
    const extraction = extractionConfigFrom(process.env);
    // Bill photos are read only with a key, and only while the company has switched it on (checked
    // for each read). A demo site sends nothing outside.
    const bills = readerConfigFrom(process.env);
    // Microsoft 365 calendars: written only with all three variables set; a demo never calls out.
    const calendarWriter = calendarWriterFrom(env);
    console.info(`[worker] staff calendars: ${calendarSetup(env)}`);
    await registerJobs(boss, {
      calendarWriter,
      billReader: bills.apiKey && !env.DEMO_MODE ? createClaudeBillReader(bills) : null,
      billReadPollMs: 3_000,
      db: client.db,
      renderer,
      pdfRenderPollMs: 5_000,
      resumeExtractor:
        extraction.apiKey && !env.DEMO_MODE ? createClaudeResumeExtractor(extraction) : null,
      extractionPollMs: 5_000,
      offersLetterPollMs: 5_000,
      onboardingFormPollMs: 5_000,
      joiningPollMs: 5_000,
      payrollRunPollMs: 3_000,
      movementLetterPollMs: 5_000,
    });
    if (quiet) {
      const queues = await catchUp(boss);
      console.info(`[worker] caught up: ran ${queues.length} sweeps for whatever fell due`);
    }
  } catch (error) {
    await stopRuntime(boss, renderer, client.close, connections.closed).catch(() => undefined);
    throw error;
  }

  console.info(
    '[worker] ready: pg-boss started; health, approvals, notification, document, e-sign and PDF jobs registered',
  );
  return { stop: () => stopRuntime(boss, renderer, client.close, connections.closed) };
}

async function stopRuntime(
  boss: PgBoss,
  renderer: { close(): Promise<void> },
  closeClient: () => Promise<void>,
  connectionsClosed: () => Promise<number>,
): Promise<void> {
  stopJobTimers();
  // Finishes jobs in flight (up to 30 s), then closes pg-boss's own connections.
  await boss.stop({ graceful: true, close: true, timeout: 30_000 });
  await renderer.close();
  await closeClient();
  const left = await connectionsClosed();
  if (left) console.warn(`[worker] stopped with ${left} database connections not yet closed`);
}
