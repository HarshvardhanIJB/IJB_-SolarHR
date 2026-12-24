import type { PgBoss } from 'pg-boss';
import type { PdfRenderer } from '@solarhr/core/templates';
import type { Database } from '@solarhr/db';
import {
  runAssignmentSync,
  runLearningReminders,
  runPassCertificates,
} from '@solarhr/module-learning';

/** Creates and refreshes training assignments as people join, move or a rule comes into force. */
export const LEARNING_ASSIGNMENTS_QUEUE = 'learning.assignments';
/** Certificate expiry and chasing of open training. */
export const LEARNING_REMINDERS_QUEUE = 'learning.reminders';
/** Draws the certificates of passed assessments. */
export const LEARNING_CERTIFICATES_QUEUE = 'learning.certificates';

/** Every sweep is idempotent and takes the time as an argument. Logs carry counts, never names. */
export async function registerLearningJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    renderer?: PdfRenderer | undefined;
    schedules: {
      learningAssignments?: string;
      learningReminders?: string;
      learningCertificates?: string;
    } | null;
  },
): Promise<void> {
  await boss.createQueue(LEARNING_ASSIGNMENTS_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(LEARNING_ASSIGNMENTS_QUEUE, async () => {
    const result = await runAssignmentSync(deps.db, { now: deps.now() });
    if (result.created || result.cancelled || result.restored) {
      console.info(
        `[worker] training assignments created=${result.created} cancelled=${result.cancelled} restored=${result.restored}`,
      );
    }
    return result;
  });

  await boss.createQueue(LEARNING_REMINDERS_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(LEARNING_REMINDERS_QUEUE, async () => {
    const result = await runLearningReminders(deps.db, { now: deps.now() });
    if (result.certificates || result.assignments) {
      console.info(
        `[worker] learning reminders certificates=${result.certificates} assignments=${result.assignments}`,
      );
    }
    return result;
  });

  const renderer = deps.renderer;
  if (renderer) {
    await boss.createQueue(LEARNING_CERTIFICATES_QUEUE, { policy: 'stately', retryLimit: 1 });
    await boss.work(LEARNING_CERTIFICATES_QUEUE, async () => {
      const result = await runPassCertificates(deps.db, { renderer, now: deps.now });
      if (result.drawn || result.failed) {
        console.info(
          `[worker] training certificates drawn=${result.drawn} waiting=${result.waiting} failed=${result.failed}`,
        );
      }
      return result;
    });
  }

  if (deps.schedules) {
    // Hourly: a joiner or a move shows the same day in the organisation's own time zone.
    await boss.schedule(
      LEARNING_ASSIGNMENTS_QUEUE,
      deps.schedules.learningAssignments ?? '20 * * * *',
    );
    await boss.schedule(LEARNING_REMINDERS_QUEUE, deps.schedules.learningReminders ?? '30 2 * * *');
    if (renderer) {
      await boss.schedule(
        LEARNING_CERTIFICATES_QUEUE,
        deps.schedules.learningCertificates ?? '*/2 * * * *',
      );
    }
  }
}
