import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgBoss } from 'pg-boss';
import { eq } from '@solarhr/db/orm';
import { notificationDeliveries, notificationDeliveryAttempts } from '@solarhr/db';
import {
  defineNotificationEvent,
  notify,
  registerChannelSender,
  resetChannelSenders,
  systemActor,
  withScope,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { OUTBOX_QUEUE, registerJobs, SLA_SWEEP_QUEUE } from './jobs';

const gate = await databaseTestGate();

const event = defineNotificationEvent({
  key: 'test.worker.ping',
  variables: ['title'],
  defaultChannels: ['in_app', 'email'],
  english: { title: 'Ping {{title}}', body: 'Ping body {{title}}' },
});

async function waitFor<T>(probe: () => Promise<T | undefined>, timeoutMs = 45_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** The real pg-boss wiring on a throwaway database: outbox → deliver with retry, and the sweep. */
describe.skipIf(!gate.available)('worker jobs (pg-boss, database)', () => {
  let t: SeededTestDatabase;
  let boss: PgBoss;
  let sendCalls = 0;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    registerChannelSender({
      channel: 'email',
      async send() {
        sendCalls += 1;
        if (sendCalls === 1) throw new Error('temporary failure');
        return { providerMessageId: `test-${sendCalls}` };
      },
    });
    boss = new PgBoss({ connectionString: t.url, max: 4 });
    boss.on('error', () => undefined);
    await boss.start();
    await registerJobs(boss, { db: t.client.db, deliveryRetryDelaySeconds: 1, schedules: null });
  });
  afterAll(async () => {
    resetChannelSenders();
    await boss?.stop({ graceful: false, close: true, timeout: 2_000 });
    await t?.drop();
  });

  it('delivers queued notifications through pg-boss and retries a failed send', async () => {
    await withScope(t.client.db, systemActor(t.orgId), (s) =>
      notify(s, { event, recipients: [t.userId('employee')], vars: { title: 'one' } }),
    );
    await boss.send(OUTBOX_QUEUE, {});
    const delivery = await waitFor(async () => {
      const [row] = await t.client.db
        .select()
        .from(notificationDeliveries)
        .where(eq(notificationDeliveries.eventKey, event.key));
      return row?.status === 'sent' ? row : undefined;
    });
    expect(delivery.attempts).toBe(2);
    const attempts = await t.client.db
      .select({ outcome: notificationDeliveryAttempts.outcome })
      .from(notificationDeliveryAttempts)
      .where(eq(notificationDeliveryAttempts.deliveryId, delivery.id));
    expect(attempts.map((a) => a.outcome).sort()).toEqual(['error', 'sent']);
  });

  it('runs the SLA sweep job', async () => {
    const id = await boss.send(SLA_SWEEP_QUEUE, {});
    const job = await waitFor(async () => {
      const found = await boss.getJobById(SLA_SWEEP_QUEUE, id!);
      return found?.state === 'completed' || found?.state === 'failed' ? found : undefined;
    });
    expect(job.state).toBe('completed');
  });
});
