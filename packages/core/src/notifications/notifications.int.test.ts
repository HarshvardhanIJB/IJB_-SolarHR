import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq } from '@solarhr/db/orm';
import {
  notificationDeliveries,
  notificationDeliveryAttempts,
  notificationPreferences,
  type Database,
} from '@solarhr/db';
import { systemActor } from '../access/actor';
import { withScope, type ScopedSession } from '../access/scope';
import { AccessDeniedError, ValidationError } from '../errors';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import {
  devOutbox,
  registerChannelSender,
  resetChannelSenders,
  type ChannelSender,
} from './channels';
import { deliverNotification, dispatchQueuedDeliveries } from './delivery';
import { defineNotificationEvent } from './events';
import { SensitiveContentError } from './guard';
import {
  getNotificationPreferences,
  listNotifications,
  markAllNotificationsRead,
  markNotificationsRead,
  notify,
  setNotificationPreference,
  unreadNotificationCount,
  upsertNotificationTemplate,
} from './service';

const gate = await databaseTestGate();

const thingHappened = defineNotificationEvent({
  key: 'test.thing.happened',
  variables: ['title', 'who'],
  defaultChannels: ['in_app', 'email'],
  optionalChannels: ['sms', 'whatsapp'],
  english: { title: 'Thing: {{title}}', body: '{{who}} did {{title}}.' },
});

const securityAlert = defineNotificationEvent({
  key: 'test.security.alert',
  variables: ['title'],
  defaultChannels: ['in_app', 'email'],
  mandatory: true,
  english: { title: 'Security: {{title}}', body: 'Security event: {{title}}' },
});

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe.skipIf(!gate.available)('notifications (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;
  const as = async <R>(key: string, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db, await t.actor(key), work);
  const system = <R>(work: (s: ScopedSession) => Promise<R>) =>
    withScope(db, systemActor(t.orgId), work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
  });
  afterAll(() => t?.drop());
  afterEach(() => resetChannelSenders());

  const deliveriesFor = (userKey: string, eventKey: string) =>
    db
      .select()
      .from(notificationDeliveries)
      .where(
        and(
          eq(notificationDeliveries.userId, t.userId(userKey)),
          eq(notificationDeliveries.eventKey, eventKey),
        ),
      );

  it('stores in-app notifications with list, unread count and mark read', async () => {
    const result = await system((s) =>
      notify(s, {
        event: thingHappened,
        recipients: [t.userId('employee'), t.userId('manager')],
        vars: { title: 'Timesheet', who: 'HR' },
        link: { path: '/timesheets' },
      }),
    );
    expect(result).toEqual({ inApp: 2, queued: 2 });
    await system((s) =>
      notify(s, {
        event: 'test.thing.happened',
        recipients: [t.userId('employee')],
        vars: { title: 'Payslip ready', who: 'Payroll' },
      }),
    );

    const list = await as('employee', (s) => listNotifications(s));
    expect(list.map((n) => n.title)).toEqual(['Thing: Payslip ready', 'Thing: Timesheet']);
    expect(list[1]!.body).toBe('HR did Timesheet.');
    expect(await as('employee', (s) => unreadNotificationCount(s))).toBe(2);
    expect(await as('manager', (s) => unreadNotificationCount(s))).toBe(1);

    // Marking someone else's notification does nothing.
    expect(await as('manager', (s) => markNotificationsRead(s, [list[0]!.id]))).toBe(0);
    expect(await as('employee', (s) => markNotificationsRead(s, [list[0]!.id]))).toBe(1);
    expect(await as('employee', (s) => unreadNotificationCount(s))).toBe(1);
    expect((await as('employee', (s) => listNotifications(s, { unreadOnly: true }))).length).toBe(
      1,
    );
    expect(await as('employee', (s) => markAllNotificationsRead(s))).toBe(1);
    expect(await as('employee', (s) => unreadNotificationCount(s))).toBe(0);
  });

  it('respects channel preferences and optional channels', async () => {
    await as('interviewer', (s) =>
      setNotificationPreference(s, {
        eventKey: thingHappened.key,
        channel: 'email',
        enabled: false,
      }),
    );
    await as('interviewer', (s) =>
      setNotificationPreference(s, { eventKey: thingHappened.key, channel: 'sms', enabled: true }),
    );
    const result = await system((s) =>
      notify(s, {
        event: thingHappened,
        recipients: [t.userId('interviewer')],
        vars: { title: 'Interview', who: 'HR' },
      }),
    );
    expect(result).toEqual({ inApp: 1, queued: 1 });
    const rows = await deliveriesFor('interviewer', thingHappened.key);
    expect(rows.map((row) => row.channel)).toEqual(['sms']);
    expect(rows[0]!.destination).toMatch(/^\+91/);

    const preferences = await as('interviewer', (s) => getNotificationPreferences(s));
    expect(preferences.filter((p) => p.eventKey === thingHappened.key)).toEqual([
      { eventKey: thingHappened.key, channel: 'in_app', enabled: true, mandatory: false },
      { eventKey: thingHappened.key, channel: 'email', enabled: false, mandatory: false },
      { eventKey: thingHappened.key, channel: 'sms', enabled: true, mandatory: false },
      { eventKey: thingHappened.key, channel: 'whatsapp', enabled: false, mandatory: false },
    ]);
  });

  it('keeps mandatory events on every default channel', async () => {
    const error = await errorOf(
      as('payroll', (s) =>
        setNotificationPreference(s, {
          eventKey: securityAlert.key,
          channel: 'email',
          enabled: false,
        }),
      ),
    );
    expect((error as ValidationError).code).toBe('errors.notifications.mandatory');
    // Even a row written behind the service's back is ignored.
    await db.insert(notificationPreferences).values({
      orgId: t.orgId,
      userId: t.userId('payroll'),
      eventKey: securityAlert.key,
      channel: 'email',
      enabled: false,
    });
    const result = await system((s) =>
      notify(s, {
        event: securityAlert,
        recipients: [t.userId('payroll')],
        vars: { title: 'New device' },
      }),
    );
    expect(result).toEqual({ inApp: 1, queued: 1 });
  });

  it('refuses sensitive values in variables, rendered text and templates', async () => {
    for (const title of ['PAN ABCDE1234F', 'Aadhaar 2345 6789 0123', 'Your code is 482913']) {
      expect(
        await errorOf(
          system((s) =>
            notify(s, {
              event: thingHappened,
              recipients: [t.userId('employee')],
              vars: { title, who: 'x' },
            }),
          ),
        ),
      ).toBeInstanceOf(SensitiveContentError);
    }
    expect(
      await errorOf(
        system((s) =>
          notify(s, {
            event: thingHappened,
            recipients: [t.userId('employee')],
            vars: { title: 'x', who: 'y', amount: '1' } as never,
          }),
        ),
      ),
    ).toBeInstanceOf(ValidationError);
    expect(
      await errorOf(
        as('hradmin', (s) =>
          upsertNotificationTemplate(s, {
            eventKey: thingHappened.key,
            channel: 'email',
            body: 'Credited to account 000111222333',
          }),
        ),
      ),
    ).toBeInstanceOf(SensitiveContentError);
  });

  it('uses org templates over the built-in text; only template managers may change them', async () => {
    expect(
      await errorOf(
        as('employee', (s) =>
          upsertNotificationTemplate(s, {
            eventKey: thingHappened.key,
            channel: 'in_app',
            body: 'x',
          }),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);
    expect(
      await errorOf(
        as('hradmin', (s) =>
          upsertNotificationTemplate(s, {
            eventKey: thingHappened.key,
            channel: 'in_app',
            body: '{{unknown}}',
          }),
        ),
      ),
    ).toBeInstanceOf(ValidationError);
    await as('hradmin', (s) =>
      upsertNotificationTemplate(s, {
        eventKey: thingHappened.key,
        channel: 'in_app',
        subject: 'Heads up: {{title}}',
        body: '{{title}} — by {{who}}',
      }),
    );
    await system((s) =>
      notify(s, {
        event: thingHappened,
        recipients: [t.userId('director')],
        vars: { title: 'Board pack', who: 'Admin' },
      }),
    );
    const [latest] = await as('director', (s) => listNotifications(s, { limit: 1 }));
    expect(latest).toMatchObject({ title: 'Heads up: Board pack', body: 'Board pack — by Admin' });
    // Email still uses the built-in English text.
    const [email] = await deliveriesFor('director', thingHappened.key);
    expect(email).toMatchObject({ subject: 'Thing: Board pack', body: 'Admin did Board pack.' });
  });

  it('dispatches the outbox, retries failed sends and logs every attempt', async () => {
    let calls = 0;
    const flaky: ChannelSender = {
      channel: 'email',
      async send(message) {
        calls += 1;
        if (calls <= 2) throw new Error(`smtp timeout ${calls}`);
        devOutbox.push(message);
        return { providerMessageId: 'msg-1' };
      },
    };
    registerChannelSender(flaky);

    await db.update(notificationDeliveries).set({ status: 'sent' }); // earlier tests' rows
    await system((s) =>
      notify(s, {
        event: thingHappened,
        recipients: [t.userId('hrexec')],
        vars: { title: 'Retry me', who: 'HR' },
      }),
    );
    const enqueued: string[] = [];
    expect(
      await dispatchQueuedDeliveries(db, { enqueue: async ({ id }) => void enqueued.push(id) }),
    ).toEqual({ dispatched: 1 });
    // A second dispatch finds nothing: the row is no longer queued.
    expect(await dispatchQueuedDeliveries(db, { enqueue: async () => undefined })).toEqual({
      dispatched: 0,
    });

    const id = enqueued[0]!;
    expect(await deliverNotification(db, id)).toBe('retry');
    expect(await deliverNotification(db, id)).toBe('retry');
    expect(await deliverNotification(db, id)).toBe('sent');
    expect(await deliverNotification(db, id)).toBe('skipped');
    const [delivery] = await db
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.id, id));
    expect(delivery).toMatchObject({ status: 'sent', attempts: 3, providerMessageId: 'msg-1' });
    const attempts = await db
      .select()
      .from(notificationDeliveryAttempts)
      .where(eq(notificationDeliveryAttempts.deliveryId, id))
      .orderBy(asc(notificationDeliveryAttempts.attempt));
    expect(attempts.map((a) => [a.attempt, a.outcome, a.error])).toEqual([
      [1, 'error', 'smtp timeout 1'],
      [2, 'error', 'smtp timeout 2'],
      [3, 'sent', null],
    ]);
    expect(devOutbox.at(-1)).toMatchObject({ to: t.email('hrexec'), subject: 'Thing: Retry me' });
  });

  it('marks a delivery failed after its last attempt', async () => {
    registerChannelSender({
      channel: 'email',
      async send() {
        throw new Error('mailbox unavailable');
      },
    });
    await system((s) =>
      notify(s, {
        event: thingHappened,
        recipients: [t.userId('admin')],
        vars: { title: 'Doomed', who: 'x' },
      }),
    );
    const [row] = await deliveriesFor('admin', thingHappened.key);
    const outcomes = [];
    for (let i = 0; i < row!.maxAttempts + 1; i += 1)
      outcomes.push(await deliverNotification(db, row!.id));
    expect(outcomes).toEqual(['retry', 'retry', 'retry', 'retry', 'failed', 'skipped']);
    const [after] = await deliveriesFor('admin', thingHappened.key);
    expect(after).toMatchObject({
      status: 'failed',
      attempts: 5,
      lastError: 'mailbox unavailable',
    });
  });

  it('keeps a delivery waiting when a production site has no sender for its channel', async () => {
    await system((s) =>
      notify(s, {
        event: thingHappened,
        recipients: [t.userId('director')],
        vars: { title: 'Prod', who: 'x' },
      }),
    );
    const rows = await deliveriesFor('director', thingHappened.key);
    const fresh = rows.find((row) => row.status === 'queued')!;
    expect(await deliverNotification(db, fresh.id, { production: true })).toBe('waiting');
    const [after] = await db
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.id, fresh.id));
    expect(after).toMatchObject({ status: 'queued', attempts: 0, sentAt: null });
  });
});
