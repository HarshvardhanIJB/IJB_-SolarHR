import { CLEARANCE_GATE, OFFBOARDING_PAYMENT_CHECK } from '@solarhr/module-offboarding';
import {
  FORMER_PAYMENT_CHECK,
  requireFormerPaymentChecks,
  requireSettlementGates,
} from '@solarhr/module-settlements';
import type { PgBoss } from 'pg-boss';
import {
  DELIVERY_MAX_ATTEMPTS,
  deliverNotification,
  dispatchQueuedDeliveries,
  runSlaSweep,
  type CalendarWriter,
} from '@solarhr/core';
import {
  closeRemovableFileOwners,
  runExpirySweep,
  runRetentionSweep,
} from '@solarhr/core/documents';
import { runEsignExpirySweep } from '@solarhr/core/esign';
import { runRenderSweep, type PdfRenderer } from '@solarhr/core/templates';
import type { Database } from '@solarhr/db';
import { runExtractionSweep, type ResumeExtractor } from '@solarhr/module-recruitment';
import { registerLateCloseItems } from '@solarhr/module-statutory';
import { registerAssetAndMovementJobs } from './assets-movements-jobs';
import { registerAttendanceJobs } from './attendance-jobs';
import { registerCalendarJobs } from './calendar-jobs';
import { registerBackupJobs } from './backup-jobs';
import { registerGoLiveJobs } from './go-live-jobs';
import { registerOffersJobs } from './offers-jobs';
import { registerOnboardingJobs } from './onboarding-jobs';
import { registerJoiningJobs } from './joining-jobs';
import { registerLeaveJobs } from './leave-jobs';
import { registerExpensesJobs, stopBillReadTimer } from './expenses-jobs';
import type { BillReader } from '@solarhr/module-expenses';
import { registerSettlementsJobs } from './settlements-jobs';
// Loans plug into payroll (an input source and a lock hook) when imported; the worker computes runs.
import '@solarhr/module-loans';
import '@solarhr/module-incentives';
import '@solarhr/module-tax-declarations';
// Gives a pay run the pay and tax of months paid outside the product; without it a run would work
// out tax on part of a year.
import '@solarhr/module-opening-pay';
import { registerIncentivesJobs } from './incentives-jobs';
// Petty cash declares its approval entities when imported; the SLA sweep reads them.
import '@solarhr/module-petty-cash';
import '@solarhr/module-benefits';
import { registerCompensationJobs } from './compensation-jobs';
import { registerOffboardingJobs } from './offboarding-jobs';
import { registerHelpdeskJobs } from './helpdesk-jobs';
import { registerEngagementJobs } from './engagement-jobs';
import { registerPerformanceJobs } from './performance-jobs';
import { registerLearningJobs } from './learning-jobs';
import { registerPayrollOutputsJobs } from './payroll-outputs-jobs';
import { registerPayrollRunJobs } from './payroll-run-jobs';
import { registerStatutoryJobs } from './statutory-jobs';
import { registerReportsJobs } from './reports-jobs';
import { registerPeriodCloseJobs } from './period-close-jobs';
import { registerTimesheetJobs } from './timesheets-jobs';
import { registerVaultJobs } from './vault-jobs';

export const HEALTH_QUEUE = 'health';
/** Reminds and escalates approval steps past their SLA (CORE-05). */
export const SLA_SWEEP_QUEUE = 'approvals.sla-sweep';
/** Moves queued external notifications into delivery jobs (CORE-07). */
export const OUTBOX_QUEUE = 'notifications.outbox';
/** Sends one email / SMS / WhatsApp delivery; retried by pg-boss. */
export const DELIVER_QUEUE = 'notifications.deliver';

/** Reminders for documents nearing or past expiry (CORE-08). */
export const DOC_EXPIRY_QUEUE = 'documents.expiry-sweep';
/** Marks documents past retention as due for an explicit purge confirmation (CORE-08). */
export const DOC_RETENTION_QUEUE = 'documents.retention-sweep';
/** Closes signing requests past their expiry (CORE-10). */
export const ESIGN_EXPIRY_QUEUE = 'esign.expiry-sweep';
/** Reads queued resumes into suggested profile fields (REC-05). */
export const RESUME_EXTRACTION_QUEUE = 'recruitment.resume-extraction';
/** Renders queued template PDFs in headless Chromium (CORE-09). */
export const PDF_RENDER_QUEUE = 'documents.pdf-render';

export function handleHealthJob(): { ok: true } {
  return { ok: true };
}

export interface JobDeps {
  db: Database;
  /** Injected clock for tests. */
  now?: () => Date;
  /** Seconds before the first retry of a failed delivery (doubles each time). */
  deliveryRetryDelaySeconds?: number;
  /** Cron schedules; set to null in tests to trigger jobs by hand. Omitted keys use the defaults. */
  schedules?: {
    slaSweep: string;
    outbox: string;
    documentExpiry?: string;
    documentRetention?: string;
    esignExpiry?: string;
    pdfRender?: string;
    resumeExtraction?: string;
    attendanceAutoCheckout?: string;
    attendanceNightly?: string;
    offersLetters?: string;
    offersSweep?: string;
    onboardingForms?: string;
    onboardingFollow?: string;
    joiningSweep?: string;
    joiningReminders?: string;
    leaveAccrual?: string;
    leaveCompOff?: string;
    periodCloseReminders?: string;
    payrollRunCompute?: string;
    payrollOutputs?: string;
    statutoryReminders?: string;
    statutoryRegisters?: string;
    reportExports?: string;
    expenseVouchers?: string;
    billRead?: string;
    billPlaces?: string;
    billUploads?: string;
    assetReminders?: string;
    movementsApply?: string;
    movementsLetters?: string;
    settlementStatements?: string;
    offboardingDaily?: string;
    offboardingLetters?: string;
    revisionLetters?: string;
    incentiveStatements?: string;
    performanceReminders?: string;
    backupTick?: string;
    goLiveSweep?: string;
    engagementHourly?: string;
    learningAssignments?: string;
    learningReminders?: string;
    learningCertificates?: string;
    helpdeskSweep?: string;
    timesheetReminders?: string;
    vaultExports?: string;
    calendarSync?: string;
  } | null;
  /**
   * Writes to people's Microsoft 365 calendars. Null or missing: entries are queued and wait (a
   * real site with no Microsoft app). A demo is given the stand-in, which sends nothing.
   */
  calendarWriter?: CalendarWriter | null;
  /**
   * Headless-browser PDF renderer. Without one, template PDFs are not rendered by this worker
   * (the queue is not registered).
   */
  renderer?: PdfRenderer;
  /** Also poll for queued PDFs this often (ms); cron alone has a one-minute floor. */
  pdfRenderPollMs?: number;
  /**
   * Reads resumes into suggestions. Null or missing: queued runs are marked skipped (no key on
   * this machine). It never writes a profile; a person confirms each field.
   */
  resumeExtractor?: ResumeExtractor | null;
  /** Also poll for queued resume extractions this often (ms). */
  extractionPollMs?: number;
  /**
   * Reads bill photos into proposals. Null or missing: queued reads are marked skipped. It never
   * writes a claim; the claimant confirms each value.
   */
  billReader?: BillReader | null;
  /** Also poll for queued bill photos this often (ms). */
  billReadPollMs?: number;
  /** Also poll for approved offer letters this often (ms). */
  offersLetterPollMs?: number;
  onboardingFormPollMs?: number;
  joiningPollMs?: number;
  /** Also poll for movement letters this often (ms). */
  movementLetterPollMs?: number;
  /** Also poll for queued payroll runs this often (ms). */
  payrollRunPollMs?: number;
}

let pollTimer: ReturnType<typeof setInterval> | undefined;
let extractionTimer: ReturnType<typeof setInterval> | undefined;
const offersTimer: { current?: ReturnType<typeof setInterval> | undefined } = {};
const onboardingTimer: { current?: ReturnType<typeof setInterval> | undefined } = {};
const joiningTimer: { current?: ReturnType<typeof setInterval> | undefined } = {};
const payrollTimer: { current?: ReturnType<typeof setInterval> | undefined } = {};
const movementTimer: { current?: ReturnType<typeof setInterval> | undefined } = {};

/** Stops the poll timers started by registerJobs. */
export function stopJobTimers(): void {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = undefined;
  if (extractionTimer) clearInterval(extractionTimer);
  extractionTimer = undefined;
  if (offersTimer.current) clearInterval(offersTimer.current);
  offersTimer.current = undefined;
  if (onboardingTimer.current) clearInterval(onboardingTimer.current);
  onboardingTimer.current = undefined;
  if (joiningTimer.current) clearInterval(joiningTimer.current);
  joiningTimer.current = undefined;
  if (payrollTimer.current) clearInterval(payrollTimer.current);
  payrollTimer.current = undefined;
  if (movementTimer.current) clearInterval(movementTimer.current);
  movementTimer.current = undefined;
  stopBillReadTimer();
}

export class DeliveryRetry extends Error {
  constructor(readonly deliveryId: string) {
    super(`Delivery ${deliveryId} failed; retrying`);
    this.name = 'DeliveryRetry';
  }
}

/** Registers every queue, worker and schedule. Logs carry ids and counts, never message text. */
export async function registerJobs(boss: PgBoss, deps: JobDeps): Promise<void> {
  // Start-up: the worker never runs without the gates settlements rely on.
  requireSettlementGates([CLEARANCE_GATE]);
  // And every check in front of a payment after exit (WP-39): the worker computes runs.
  requireFormerPaymentChecks([FORMER_PAYMENT_CHECK, OFFBOARDING_PAYMENT_CHECK]);
  // A period does not close over an undecided late-arrival deduction.
  registerLateCloseItems();
  // Every module is loaded: none may claim more files as removable from here on.
  closeRemovableFileOwners();
  const now = deps.now ?? (() => new Date());
  const schedules =
    deps.schedules === undefined
      ? { slaSweep: '*/5 * * * *', outbox: '* * * * *' }
      : deps.schedules;

  await boss.createQueue(HEALTH_QUEUE);
  await boss.work(HEALTH_QUEUE, async () => {
    handleHealthJob();
  });

  // One sweep at a time is enough; the sweep itself is idempotent.
  await boss.createQueue(SLA_SWEEP_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(SLA_SWEEP_QUEUE, async () => {
    const result = await runSlaSweep(deps.db, { now: now() });
    if (result.reminded || result.escalated || result.rerouted || result.errors) {
      console.info(
        `[worker] sla-sweep reminded=${result.reminded} escalated=${result.escalated} rerouted=${result.rerouted} errors=${result.errors}`,
      );
    }
    return result;
  });

  await boss.createQueue(OUTBOX_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.createQueue(DELIVER_QUEUE, {
    retryLimit: DELIVERY_MAX_ATTEMPTS - 1,
    retryDelay: deps.deliveryRetryDelaySeconds ?? 30,
    retryBackoff: true,
  });
  await boss.work(OUTBOX_QUEUE, async () => {
    const result = await dispatchQueuedDeliveries(deps.db, {
      now,
      enqueue: async ({ id }) => {
        await boss.send(DELIVER_QUEUE, { deliveryId: id }, { singletonKey: id });
      },
    });
    // Counts and fixed reasons only: never who or what.
    for (const row of result.marked ?? []) {
      console.warn(
        `[worker] deliveries marked not sent: channel=${row.channel} count=${row.count} reason="${row.reason}"`,
      );
    }
    if (result.requeued) console.warn(`[worker] deliveries queued again: ${result.requeued}`);
    return result;
  });
  await boss.work<{ deliveryId: string }>(DELIVER_QUEUE, async ([job]) => {
    if (!job) return;
    const outcome = await deliverNotification(deps.db, job.data.deliveryId, { now });
    // Throwing hands the retry (with backoff) to pg-boss; the attempt is already logged.
    if (outcome === 'retry') throw new DeliveryRetry(job.data.deliveryId);
    if (outcome === 'failed') console.warn(`[worker] delivery ${job.data.deliveryId} failed`);
    return { outcome };
  });

  // Document store (CORE-08), e-signature (CORE-10) and PDF generation (CORE-09). Each sweep is
  // idempotent and takes the time as an argument, so a re-run or a late run is harmless.
  await boss.createQueue(DOC_EXPIRY_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(DOC_EXPIRY_QUEUE, async () => {
    const result = await runExpirySweep(deps.db, { now: now() });
    if (result.reminded || result.expired || result.errors) {
      console.info(
        `[worker] document expiry reminded=${result.reminded} expired=${result.expired} errors=${result.errors}`,
      );
    }
    return result;
  });
  await boss.createQueue(DOC_RETENTION_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(DOC_RETENTION_QUEUE, async () => {
    const result = await runRetentionSweep(deps.db, { now: now() });
    if (result.marked) console.info(`[worker] retention marked=${result.marked}`);
    return result;
  });
  await boss.createQueue(ESIGN_EXPIRY_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(ESIGN_EXPIRY_QUEUE, async () => {
    const result = await runEsignExpirySweep(deps.db, { now: now() });
    if (result.expired) console.info(`[worker] signing requests expired=${result.expired}`);
    return result;
  });
  const renderer = deps.renderer;
  if (renderer) {
    await boss.createQueue(PDF_RENDER_QUEUE, { policy: 'stately', retryLimit: 1 });
    await boss.work(PDF_RENDER_QUEUE, async () => {
      const result = await runRenderSweep(deps.db, { renderer, now });
      if (result.done || result.failed) {
        console.info(`[worker] pdf render done=${result.done} failed=${result.failed}`);
      }
      return result;
    });
    if (deps.pdfRenderPollMs) {
      stopJobTimers();
      pollTimer = setInterval(() => {
        void boss
          .send(PDF_RENDER_QUEUE, {}, { singletonKey: 'poll', singletonSeconds: 1 })
          .catch(() => undefined);
      }, deps.pdfRenderPollMs);
      pollTimer.unref();
    }
  }

  // Resume extraction (REC-05): one sweep at a time; logs carry counts, never resume text.
  await boss.createQueue(RESUME_EXTRACTION_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(RESUME_EXTRACTION_QUEUE, async () => {
    const result = await runExtractionSweep(deps.db, {
      extractor: deps.resumeExtractor ?? null,
      now,
    });
    if (result.done || result.failed || result.skipped) {
      console.info(
        `[worker] resume extraction done=${result.done} failed=${result.failed} skipped=${result.skipped}`,
      );
    }
    return result;
  });
  if (deps.extractionPollMs) {
    if (extractionTimer) clearInterval(extractionTimer);
    extractionTimer = setInterval(() => {
      void boss
        .send(RESUME_EXTRACTION_QUEUE, {}, { singletonKey: 'poll', singletonSeconds: 1 })
        .catch(() => undefined);
    }, deps.extractionPollMs);
    extractionTimer.unref();
  }

  await registerAttendanceJobs(boss, { db: deps.db, now, schedules });
  await registerOffersJobs(
    boss,
    {
      db: deps.db,
      now,
      renderer: deps.renderer,
      letterPollMs: deps.offersLetterPollMs,
      schedules,
    },
    offersTimer,
  );
  await registerOnboardingJobs(
    boss,
    {
      db: deps.db,
      now,
      renderer: deps.renderer,
      formPollMs: deps.onboardingFormPollMs,
      schedules,
    },
    onboardingTimer,
  );
  await registerJoiningJobs(
    boss,
    { db: deps.db, now, renderer: deps.renderer, pollMs: deps.joiningPollMs, schedules },
    joiningTimer,
  );
  await registerLeaveJobs(boss, { db: deps.db, now, schedules });
  await registerPeriodCloseJobs(boss, { db: deps.db, now, schedules });
  await registerTimesheetJobs(boss, { db: deps.db, now, schedules });
  await registerPayrollRunJobs(
    boss,
    { db: deps.db, now, pollMs: deps.payrollRunPollMs, schedules },
    payrollTimer,
  );
  await registerPayrollOutputsJobs(boss, { db: deps.db, now, renderer: deps.renderer, schedules });
  await registerStatutoryJobs(boss, { db: deps.db, now, renderer: deps.renderer, schedules });
  await registerExpensesJobs(boss, {
    db: deps.db,
    now,
    renderer: deps.renderer,
    billReader: deps.billReader,
    billReadPollMs: deps.billReadPollMs,
    schedules,
  });
  await registerAssetAndMovementJobs(
    boss,
    { db: deps.db, now, renderer: deps.renderer, pollMs: deps.movementLetterPollMs, schedules },
    movementTimer,
  );
  await registerSettlementsJobs(boss, { db: deps.db, renderer: deps.renderer, schedules });
  await registerOffboardingJobs(boss, { db: deps.db, now, renderer: deps.renderer, schedules });
  await registerCompensationJobs(boss, { db: deps.db, now, renderer: deps.renderer, schedules });
  await registerIncentivesJobs(boss, { db: deps.db, now, renderer: deps.renderer, schedules });
  await registerPerformanceJobs(boss, { db: deps.db, now, schedules });
  await registerBackupJobs(boss, { db: deps.db, now, schedules });
  await registerGoLiveJobs(boss, { db: deps.db, now, schedules });
  await registerEngagementJobs(boss, { db: deps.db, now, schedules });
  await registerLearningJobs(boss, { db: deps.db, now, renderer: deps.renderer, schedules });
  await registerHelpdeskJobs(boss, { db: deps.db, now, schedules });
  await registerReportsJobs(boss, { db: deps.db, now, renderer: deps.renderer, schedules });
  await registerVaultJobs(boss, { db: deps.db, now, schedules });
  await registerCalendarJobs(boss, {
    db: deps.db,
    now,
    writer: deps.calendarWriter ?? null,
    schedules,
  });

  if (schedules) {
    await boss.schedule(SLA_SWEEP_QUEUE, schedules.slaSweep);
    await boss.schedule(OUTBOX_QUEUE, schedules.outbox);
    await boss.schedule(DOC_EXPIRY_QUEUE, schedules.documentExpiry ?? '15 2 * * *');
    await boss.schedule(DOC_RETENTION_QUEUE, schedules.documentRetention ?? '45 2 * * *');
    await boss.schedule(ESIGN_EXPIRY_QUEUE, schedules.esignExpiry ?? '*/15 * * * *');
    if (renderer) await boss.schedule(PDF_RENDER_QUEUE, schedules.pdfRender ?? '* * * * *');
    await boss.schedule(RESUME_EXTRACTION_QUEUE, schedules.resumeExtraction ?? '* * * * *');
  }
}
