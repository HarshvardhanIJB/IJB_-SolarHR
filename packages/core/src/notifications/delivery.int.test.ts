import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  accessChanges,
  auditLog,
  calendarFeeds,
  notificationChannelStates,
  notificationChannelTemplates,
  notificationDeliveries,
  notificationDeliveryExtras,
  notifications,
  orgs,
  users,
  type Database,
} from '@solarhr/db';
import { systemActor } from '../access/actor';
import { withScope, type ScopedSession } from '../access/scope';
import { AccessDeniedError, ValidationError } from '../errors';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import {
  failedDeliveries,
  messageDeliveryOverview,
  registerResendCheck,
  removeChannelTemplate,
  resendDelivery,
  saveChannelTemplate,
  sendTestMessage,
  stopDelivery,
} from './admin';
import {
  calendarFeedStatus,
  findCalendarFeed,
  hashCalendarToken,
  issueCalendarFeed,
  setCalendarAddressesOffered,
  turnOffCalendarFeed,
} from './calendar-feed';
import {
  DeliveryError,
  registerChannelSender,
  resetChannelSenders,
  type ExternalChannel,
  type OutgoingMessage,
} from './channels';
import { deliverNotification, dispatchQueuedDeliveries } from './delivery';
import {
  EMPTY_VALUE_REASON,
  LOST_JOB_REASON,
  NO_TEMPLATE_REASON,
  notSetUpReason,
  pausedReason,
  REQUEUED_TOO_OFTEN_REASON,
  SENSITIVE_VALUE_REASON,
  STOPPED_REASON,
  TEST_EVENT_KEY,
  TOO_OLD_REASON,
} from './delivery-rules';
import { defineNotificationEvent } from './events';
import { notify, setNotificationPreference } from './service';

const gate = await databaseTestGate();

/** Wording that uses one of its two variables. */
const partial = defineNotificationEvent({
  key: 'test.delivery.partial',
  variables: ['shown', 'hidden'],
  defaultChannels: ['sms'],
  english: { title: 'Note', body: '{{shown}}' },
});

const reminder = defineNotificationEvent({
  key: 'test.delivery.reminder',
  variables: ['title', 'who'],
  defaultChannels: ['email', 'sms'],
  english: { title: 'Reminder: {{title}}', body: '{{who}}: {{title}}.' },
});

describe.skipIf(!gate.available)('message delivery (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;
  const as = async <R>(key: string, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db, await t.actor(key), work);
  const system = <R>(work: (s: ScopedSession) => Promise<R>) =>
    withScope(db, systemActor(t.orgId), work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
    // Off unless a company turns it on; calendar-switch.int.test.ts covers the switch itself.
    await as('admin', (s) => setCalendarAddressesOffered(s, true));
  });
  afterAll(() => t?.drop());
  afterEach(async () => {
    resetChannelSenders();
    await db.delete(notificationDeliveries);
    await db.delete(notificationChannelStates);
  });

  const send = (who: string, extra: { calendar?: { filename: string; content: string } } = {}) =>
    system((s) =>
      notify(s, {
        event: reminder,
        recipients: [t.userId(who)],
        vars: { title: 'Safety talk', who: 'HR' },
        ...extra,
      }),
    );
  const rowOf = async (channel: ExternalChannel) => {
    const [row] = await db
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.channel, channel));
    return row!;
  };
  /** A fake of a real server: keeps what it was handed, or fails as told. */
  const fake = (channel: ExternalChannel, failure?: Error, needsTemplate = false) => {
    const handed: OutgoingMessage[] = [];
    registerChannelSender({
      channel,
      needsTemplate,
      async send(message) {
        handed.push(message);
        if (failure) throw failure;
        return { providerMessageId: `${channel}-1` };
      },
    });
    return handed;
  };
  const production = { production: true };

  it('keeps deliveries waiting while a channel is not set up, then marks them not sent', async () => {
    await send('hrexec');
    const enqueued: string[] = [];
    const dispatch = () =>
      dispatchQueuedDeliveries(db, {
        ...production,
        enqueue: async ({ id }) => void enqueued.push(id),
      });
    expect(await dispatch()).toEqual({ dispatched: 0 });
    expect(await rowOf('email')).toMatchObject({ status: 'queued', attempts: 0, sentAt: null });

    await db
      .update(notificationDeliveries)
      .set({ createdAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000) });
    await dispatch();
    expect(await rowOf('email')).toMatchObject({
      status: 'failed',
      attempts: 0,
      lastError: notSetUpReason('email'),
      sentAt: null,
    });
    expect(enqueued).toEqual([]);
  });

  it('does not retry a permanent failure, and retries a temporary one', async () => {
    fake(
      'email',
      new DeliveryError('The mail server refused the recipient’s address (550).', 'message'),
    );
    fake('sms', new DeliveryError('The gateway could not be reached securely.', 'temporary'));
    await send('hrexec');
    expect(await deliverNotification(db, (await rowOf('email')).id, production)).toBe('failed');
    expect(await deliverNotification(db, (await rowOf('sms')).id, production)).toBe('retry');
    expect(await rowOf('email')).toMatchObject({
      status: 'failed',
      attempts: 1,
      lastError: 'The mail server refused the recipient’s address (550).',
      sentAt: null,
    });
    expect(await rowOf('sms')).toMatchObject({ status: 'dispatched', attempts: 1 });
  });

  it('sends nothing to a gateway without a registered template, and says so', async () => {
    const handed = fake('sms', undefined, true);
    await send('hrexec');
    const row = await rowOf('sms');
    expect(await deliverNotification(db, row.id, production)).toBe('not_sent');
    expect(handed).toEqual([]);
    expect(await rowOf('sms')).toMatchObject({
      status: 'failed',
      attempts: 0,
      lastError: NO_TEMPLATE_REASON,
    });
    const overview = await as('hradmin', (s) => messageDeliveryOverview(s));
    expect(overview.find((c) => c.channel === 'sms')!.notSent[0]).toMatchObject({
      result: 'not_sent',
      reason: NO_TEMPLATE_REASON,
    });
  });

  it('sends the template id and the values in the template’s order', async () => {
    await as('hradmin', (s) =>
      saveChannelTemplate(s, {
        eventKey: reminder.key,
        channel: 'sms',
        templateId: '1107000000000000001',
        variables: ['who', 'title'],
      }),
    );
    const handed = fake('sms', undefined, true);
    await send('hrexec');
    expect(await deliverNotification(db, (await rowOf('sms')).id, production)).toBe('sent');
    expect(handed[0]!.template).toEqual({
      id: '1107000000000000001',
      values: ['HR', 'Safety talk'],
    });
  });

  it('does not send a template with a blank in it', async () => {
    const handed = fake('sms', undefined, true);
    await system((s) =>
      notify(s, { event: reminder, recipients: [t.userId('hrexec')], vars: { title: 'Talk' } }),
    );
    expect(await deliverNotification(db, (await rowOf('sms')).id, production)).toBe('not_sent');
    expect(handed).toEqual([]);
    expect(await rowOf('sms')).toMatchObject({ status: 'failed', lastError: EMPTY_VALUE_REASON });
  });

  const HOUR = 60 * 60 * 1000;
  const run = (now = new Date()) =>
    dispatchQueuedDeliveries(db, {
      ...production,
      now: () => now,
      enqueue: async () => undefined,
    });
  const deliver = (id: string) => deliverNotification(db, id, production);
  const states = () => db.select().from(notificationChannelStates);
  const paused = async () => (await states()).filter((s) => s.pausedAt !== null);
  const age = (days: number, id?: string) =>
    db
      .update(notificationDeliveries)
      .set({ createdAt: new Date(Date.now() - days * 24 * HOUR) })
      .where(id ? eq(notificationDeliveries.id, id) : undefined);
  const byId = async (id: string) =>
    (await db.select().from(notificationDeliveries).where(eq(notificationDeliveries.id, id)))[0]!;
  /** One e-mail to each of these people, in this order. */
  const mailTo = async (...who: string[]) => {
    const ids: string[] = [];
    for (const person of who) {
      await send(person);
      const rows = await db
        .select()
        .from(notificationDeliveries)
        .where(
          and(
            eq(notificationDeliveries.channel, 'email'),
            eq(notificationDeliveries.userId, t.userId(person)),
          ),
        );
      ids.push(rows.find((row) => !ids.includes(row.id))!.id);
    }
    return ids;
  };
  /** A server that refuses some addresses in a way that looks like our setup, and takes the rest. */
  const picky = (bad: string[], failure: DeliveryError) => {
    const handed: string[] = [];
    registerChannelSender({
      channel: 'email',
      async send(message) {
        handed.push(message.to);
        if (bad.includes(message.to)) throw failure;
        return { providerMessageId: 'ok' };
      },
    });
    return handed;
  };
  const refusal = () => new DeliveryError('The gateway refused the request (400).', 'channel');
  const told = async (eventKey: string) =>
    (
      await db
        .select()
        .from(notifications)
        .where(
          and(eq(notifications.userId, t.userId('hradmin')), eq(notifications.eventKey, eventKey)),
        )
    ).length;

  it('queues a lost job again when nothing was tried', async () => {
    fake('email');
    await send('hrexec');
    await run();
    expect((await rowOf('email')).status).toBe('dispatched');
    await age(1);
    const later = await run(new Date(Date.now() + 25 * HOUR));
    expect(later.requeued).toBeGreaterThan(0);
    const row = await rowOf('email');
    expect(row).toMatchObject({ lastError: null, attempts: 0 });
    expect(row.status).not.toBe('failed');
  });

  it('gives a job that keeps being lost up after three requeues', async () => {
    fake('email');
    await send('hrexec');
    await run();
    const { id, orgId } = await rowOf('email');
    await db.insert(notificationDeliveryExtras).values({ deliveryId: id, orgId, requeues: 3 });
    const later = await run(new Date(Date.now() + 25 * HOUR));
    expect(later.marked).toContainEqual({
      channel: 'email',
      reason: REQUEUED_TOO_OFTEN_REASON,
      count: 1,
    });
  });

  it('sends nothing older than three days, on a channel that works either', async () => {
    const handed = fake('email');
    await send('hrexec');
    await age(5);
    const result = await run();
    expect(result.marked).toContainEqual({ channel: 'email', reason: TOO_OLD_REASON, count: 1 });
    expect(await rowOf('email')).toMatchObject({ status: 'failed', lastError: TOO_OLD_REASON });
    expect(handed).toEqual([]);
  });

  it('marks a lost job not confirmed when a send was under way, and says how many', async () => {
    fake('email');
    await send('hrexec');
    await run();
    const { id, orgId } = await rowOf('email');
    await db
      .insert(notificationDeliveryExtras)
      .values({ deliveryId: id, orgId, sendingSince: new Date() });
    const later = await run(new Date(Date.now() + 25 * HOUR));
    expect(later.marked).toContainEqual({ channel: 'email', reason: LOST_JOB_REASON, count: 1 });
    expect(await rowOf('email')).toMatchObject({ status: 'failed', lastError: LOST_JOB_REASON });
  });

  it('comes back later, and does not finish, while a send looks under way', async () => {
    const handed = fake('email');
    await send('hrexec');
    const { id, orgId } = await rowOf('email');
    await db
      .insert(notificationDeliveryExtras)
      .values({ deliveryId: id, orgId, sendingSince: new Date() });
    expect(await deliver(id)).toBe('retry');
    expect(handed).toEqual([]);
  });

  it('tries an attempt that may have gone out once more, then leaves it unconfirmed', async () => {
    const handed = fake(
      'email',
      new DeliveryError('Not confirmed: the mail server did not answer in time.', 'timeout'),
    );
    await send('hrexec');
    const { id } = await rowOf('email');
    expect(await deliver(id)).toBe('retry');
    expect(await deliver(id)).toBe('failed');
    expect(await deliver(id)).toBe('skipped');
    expect(handed).toHaveLength(2);
    const overview = await as('hradmin', (s) => messageDeliveryOverview(s));
    expect(overview.find((c) => c.channel === 'email')!.notSent[0]!.result).toBe('unconfirmed');
  });

  it('counts a send that was never recorded, after a crash, as one of the two', async () => {
    const handed = fake('email');
    await send('hrexec');
    const { id, orgId } = await rowOf('email');
    const old = new Date(Date.now() - 10 * 60 * 1000);
    await db
      .insert(notificationDeliveryExtras)
      .values({ deliveryId: id, orgId, sendingSince: old, unconfirmed: 1 });
    expect(await deliver(id)).toBe('failed');
    expect(handed).toEqual([]);
  });

  it('never pauses a channel for one delivery, however often it fails', async () => {
    const handed = picky([t.email('hrexec')], refusal());
    const [bad, good] = await mailTo('hrexec', 'director');
    expect(await deliver(bad!)).toBe('retry');
    expect(await deliver(good!)).toBe('sent');
    const outcomes = [];
    for (let i = 0; i < 4; i += 1) outcomes.push(await deliver(bad!));
    expect(outcomes).toEqual(['retry', 'retry', 'retry', 'failed']);
    expect(await paused()).toEqual([]);
    expect(await byId(bad!)).toMatchObject({
      status: 'failed',
      lastError: 'The gateway refused the request (400).',
    });
    expect(handed).toHaveLength(6);
  });

  it('pauses when a second recipient fails the same way, and tells the administrators', async () => {
    const why = 'The gateway did not accept the request (401).';
    const refused = fake('email', new DeliveryError(why, 'channel'));
    const before = await told('core.notifications.channel_paused');
    const [first, second, third] = await mailTo('hrexec', 'director', 'payroll');
    expect(await deliver(first!)).toBe('retry');
    expect(await deliver(second!)).toBe('waiting');
    // The next one is not even tried.
    expect(await deliver(third!)).toBe('waiting');
    expect(refused).toHaveLength(2);
    expect(await told('core.notifications.channel_paused')).toBe(before + 1);
    const overview = await as('hradmin', (s) => messageDeliveryOverview(s));
    const email = overview.find((c) => c.channel === 'email')!;
    expect(email).toMatchObject({ waiting: 3, pause: { reason: why, resumeAfter: null } });
    expect(email.waitingLines.map((line) => line.event)).toContain('Reminder: …');
    expect(JSON.stringify(email.waitingLines)).not.toContain(t.email('hrexec'));

    const working = fake('email');
    await as('hradmin', (s) => sendTestMessage(s, { channel: 'email', setup: 'ready' }));
    const [test] = await db
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.eventKey, TEST_EVENT_KEY));
    expect(await deliver(test!.id)).toBe('sent');
    expect(await paused()).toEqual([]);
    expect((await states())[0]!.testConfirmedAt).toBeTruthy();
    expect(await deliver(first!)).toBe('sent');
    expect(working).toHaveLength(2);
  });

  it('fails for good a message that still fails after the channel has worked again', async () => {
    picky([t.email('hrexec'), t.email('director')], refusal());
    const [first, second] = await mailTo('hrexec', 'director');
    expect(await deliver(first!)).toBe('retry');
    expect(await deliver(second!)).toBe('waiting');
    await as('hradmin', (s) => sendTestMessage(s, { channel: 'email', setup: 'ready' }));
    const [test] = await db
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.eventKey, TEST_EVENT_KEY));
    expect(await deliver(test!.id)).toBe('sent');
    expect(await deliver(first!)).toBe('failed');
    expect(await deliver(second!)).toBe('failed');
    expect(await paused()).toEqual([]);
    expect((await byId(first!)).lastError).toBe(
      'Refused after the channel resumed. The gateway refused the request (400).',
    );
  });

  it('pauses on a failed test, showing the reply’s field names', async () => {
    fake(
      'email',
      new DeliveryError('Not confirmed: the reply was not recognised (200).', 'unrecognised', {
        shape: 'data.ref, state',
      }),
    );
    await as('hradmin', (s) => sendTestMessage(s, { channel: 'email', setup: 'ready' }));
    const [test] = await db.select().from(notificationDeliveries);
    expect(await deliver(test!.id)).toBe('failed');
    expect((await paused())[0]!.reason).toContain('Reply fields: data.ref, state.');
  });

  it('pauses for a while, not for good, when an outage hits two people’s messages', async () => {
    fake('email', new DeliveryError('The mail server could not be reached.', 'temporary'));
    const [first, second] = await mailTo('hrexec', 'director');
    const { maxAttempts } = await byId(first!);
    const outcomes = [];
    for (let i = 0; i < maxAttempts; i += 1) outcomes.push(await deliver(first!));
    expect(outcomes.at(-1)).toBe('failed');
    expect(await paused()).toEqual([]);
    expect(await deliver(second!)).toBe('waiting');
    expect((await paused())[0]!.resumeAfter!.getTime()).toBeGreaterThan(Date.now());
    // The first was the outage's fault too, so it waits again with the rest.
    expect(await byId(first!)).toMatchObject({ status: 'queued', attempts: 0 });
    fake('email');
    await db.update(notificationChannelStates).set({ resumeAfter: new Date(Date.now() - 1) });
    expect(await deliver(first!)).toBe('sent');
    expect(await deliver(second!)).toBe('sent');
  });

  it('does not say "not sent" of what a server may have taken', async () => {
    fake(
      'email',
      new DeliveryError('The gateway could not take the message just now (502).', 'temporary', {
        maybeSent: true,
      }),
    );
    await send('hrexec');
    const { id, maxAttempts } = await rowOf('email');
    for (let i = 0; i < maxAttempts; i += 1) await deliver(id);
    expect((await byId(id)).lastError).toMatch(/^Not confirmed as sent\./);
  });

  /** A test message that gets through: what ends a pause that does not end by itself. */
  const goodTest = async () => {
    await as('hradmin', (s) => sendTestMessage(s, { channel: 'email', setup: 'ready' }));
    const [test] = await db
      .select()
      .from(notificationDeliveries)
      .where(
        and(
          eq(notificationDeliveries.eventKey, TEST_EVENT_KEY),
          eq(notificationDeliveries.status, 'queued'),
        ),
      );
    expect(await deliver(test!.id)).toBe('sent');
  };

  it('tells the administrators of a later pause, after an outage’s pause has run out', async () => {
    const [first, second, third, fourth, fifth] = await mailTo(
      'hrexec',
      'director',
      'payroll',
      'manager',
      'interviewer',
    );
    const before = await told('core.notifications.channel_paused');
    fake('email', new DeliveryError('The mail server could not be reached.', 'temporary'));
    await deliver(first!);
    expect(await deliver(second!)).toBe('waiting');
    expect(await told('core.notifications.channel_paused')).toBe(before + 1);
    // The outage's pause runs out, and ordinary messages get through again.
    await db.update(notificationChannelStates).set({ resumeAfter: new Date(Date.now() - 1) });
    fake('email');
    expect(await deliver(third!)).toBe('sent');
    expect((await states())[0]).toMatchObject({ pausedAt: null, reason: null });

    fake('email', new DeliveryError('The gateway did not accept the request (401).', 'channel'));
    await deliver(fourth!);
    expect(await deliver(fifth!)).toBe('waiting');
    expect(await told('core.notifications.channel_paused')).toBe(before + 2);
  });

  it('never sends what a person has stopped, whatever the channel then does', async () => {
    fake('email', new DeliveryError('The gateway did not accept the request (401).', 'channel'));
    const [stuck, second] = await mailTo('hrexec', 'director');
    await deliver(stuck!);
    await as('hradmin', (s) => stopDelivery(s, stuck!));
    expect((await states())[0]!.suspectDeliveryId).toBeNull();
    // The second failure is now the first witness, and nothing brings the stopped one back.
    expect(await deliver(second!)).toBe('retry');
    expect(await byId(stuck!)).toMatchObject({ status: 'failed', lastError: STOPPED_REASON });
  });

  it('keeps a delivery stopped while it was being sent, unless it did go', async () => {
    const [first, second] = await mailTo('hrexec', 'director');
    const stopping = (id: string, failure?: DeliveryError) =>
      registerChannelSender({
        channel: 'email',
        async send() {
          await as('hradmin', (s) => stopDelivery(s, id));
          if (failure) throw failure;
          return { providerMessageId: 'went' };
        },
      });
    stopping(first!, new DeliveryError('The mail server could not be reached.', 'temporary'));
    expect(await deliver(first!)).toBe('failed');
    // Under way when it was stopped, so it may have gone; it is not queued or retried.
    expect((await byId(first!)).status).toBe('failed');
    expect((await byId(first!)).lastError).toMatch(/stopped by an administrator/);
    stopping(second!);
    expect(await deliver(second!)).toBe('sent');
    expect(await byId(second!)).toMatchObject({ status: 'sent', lastError: null });
  });

  it('gives a message held in a pause its ordinary tries when the server later stumbles', async () => {
    picky([t.email('hrexec'), t.email('director')], refusal());
    const [first, second] = await mailTo('hrexec', 'director');
    await deliver(first!);
    await deliver(second!);
    await goodTest();
    fake(
      'email',
      new DeliveryError('The mail server asked to try again later (451).', 'temporary'),
    );
    expect(await deliver(first!)).toBe('retry');
    fake('email');
    expect(await deliver(first!)).toBe('sent');
  });

  it('pauses, for a while, when two people’s messages get no answer', async () => {
    fake(
      'email',
      new DeliveryError('Not confirmed: the gateway did not answer in time.', 'timeout'),
    );
    const [first, second] = await mailTo('hrexec', 'director');
    expect(await deliver(first!)).toBe('retry');
    expect(await deliver(second!)).toBe('retry');
    expect((await paused())[0]!.resumeAfter!.getTime()).toBeGreaterThan(Date.now());
    // Held while paused: the one further try is made after it.
    expect(await deliver(first!)).toBe('waiting');
  });

  const paus = async (days: number) => {
    await send('hrexec');
    const { orgId } = await rowOf('email');
    await db
      .insert(notificationChannelStates)
      .values({ orgId, channel: 'email', reason: 'The key was refused.', pausedAt: new Date() });
    await age(days);
  };

  it('warns the administrators before waiting messages are dropped, once', async () => {
    fake('email');
    await paus(2.5);
    const before = await told('core.notifications.messages_expiring');
    await run();
    await run();
    expect(await told('core.notifications.messages_expiring')).toBe(before + 1);
  });

  it('gives up on a paused channel after three days and counts what it gave up', async () => {
    fake('email');
    await paus(4);
    const result = await run();
    const reason = pausedReason('email', 'The key was refused.');
    expect(result.marked).toContainEqual({ channel: 'email', reason, count: 1 });
    const overview = await as('hradmin', (s) => messageDeliveryOverview(s));
    expect(overview.find((c) => c.channel === 'email')!.failedByReason).toEqual([
      { reason, count: 1 },
    ]);
  });

  it('lets an administrator end a waiting delivery, audited', async () => {
    fake('email');
    await send('hrexec');
    const { id } = await rowOf('email');
    await expect(as('employee', (s) => stopDelivery(s, id))).rejects.toThrow(AccessDeniedError);
    await as('hradmin', (s) => stopDelivery(s, id));
    expect(await byId(id)).toMatchObject({ status: 'failed', lastError: STOPPED_REASON });
    expect(await deliver(id)).toBe('skipped');
    const audited = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'notifications.delivery.stop'), eq(auditLog.entityId, id)));
    expect(audited).toHaveLength(1);
  });

  it('lets an administrator send a failed message again, with the checks of a first send', async () => {
    fake('email', new DeliveryError('The mail server rejected the message (554).', 'message'));
    await send('hrexec');
    const { id } = await rowOf('email');
    await deliver(id);
    const listed = await as('hradmin', (s) =>
      failedDeliveries(s, {
        channel: 'email',
        reason: 'The mail server rejected the message (554).',
      }),
    );
    expect(listed).toMatchObject([{ id, canResend: true }]);
    await expect(as('employee', (s) => resendDelivery(s, id))).rejects.toThrow(AccessDeniedError);
    await as('hradmin', (s) => resendDelivery(s, id));
    expect(await byId(id)).toMatchObject({ status: 'queued', attempts: 0, lastError: null });
    const audited = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'notifications.delivery.resend'));
    expect(audited).toHaveLength(1);

    const again = async (set: Partial<typeof notificationDeliveries.$inferInsert>) => {
      await db
        .update(notificationDeliveries)
        .set({ status: 'failed', ...set })
        .where(eq(notificationDeliveries.id, id));
      return (options?: { mayHaveArrived: boolean }) =>
        as('hradmin', (s) => resendDelivery(s, id, options));
    };
    const unsure = await again({ lastError: LOST_JOB_REASON });
    await expect(unsure()).rejects.toMatchObject({
      code: 'errors.notifications.mayHaveArrived',
    });
    await unsure({ mayHaveArrived: true });

    registerResendCheck(reminder.key, async () => {
      throw new ValidationError('errors.notifications.consentWithdrawn');
    });
    const refused = await again({ lastError: 'x' });
    await expect(refused()).rejects.toMatchObject({
      code: 'errors.notifications.consentWithdrawn',
    });
    registerResendCheck(reminder.key, async () => undefined);
    await as('hrexec', (s) =>
      setNotificationPreference(s, { eventKey: reminder.key, channel: 'email', enabled: false }),
    );
    await expect(refused()).rejects.toMatchObject({ code: 'errors.notifications.switchedOff' });
    await as('hrexec', (s) =>
      setNotificationPreference(s, { eventKey: reminder.key, channel: 'email', enabled: true }),
    );
    await age(4);
    await expect(refused()).rejects.toMatchObject({ code: 'errors.notifications.tooOld' });
  });

  it('takes a calendar file with the e-mail only', async () => {
    const mail = fake('email');
    const text = fake('sms');
    const calendar = { filename: 'invite.ics', content: 'BEGIN:VCALENDAR' };
    await send('hrexec', { calendar });
    await deliverNotification(db, (await rowOf('email')).id, production);
    await deliverNotification(db, (await rowOf('sms')).id, production);
    expect(mail[0]!.calendar).toEqual(calendar);
    expect(text[0]!.calendar).toBeUndefined();
  });

  it('shows the screen only part of an address or number, and only to an administrator', async () => {
    fake('email', new DeliveryError('The mail server rejected the message (554).', 'message'));
    await send('hrexec');
    await deliverNotification(db, (await rowOf('email')).id, production);
    const overview = await as('hradmin', (s) => messageDeliveryOverview(s));
    const text = JSON.stringify(overview);
    expect(text).not.toContain(t.email('hrexec'));
    expect(overview.find((c) => c.channel === 'email')!.notSent[0]).toMatchObject({
      result: 'failed',
      to: `h•••@${t.email('hrexec').split('@')[1]}`,
    });
    expect(overview.find((c) => c.channel === 'sms')!.waiting).toBe(1);
    for (const who of ['employee', 'manager']) {
      await expect(as(who, (s) => messageDeliveryOverview(s))).rejects.toThrow(AccessDeniedError);
      await expect(
        as(who, (s) => sendTestMessage(s, { channel: 'email', setup: 'ready' })),
      ).rejects.toThrow(AccessDeniedError);
      await expect(
        as(who, (s) =>
          saveChannelTemplate(s, {
            eventKey: reminder.key,
            channel: 'sms',
            templateId: 'x',
            variables: [],
          }),
        ),
      ).rejects.toThrow(AccessDeniedError);
      await expect(
        as(who, (s) => removeChannelTemplate(s, { eventKey: reminder.key, channel: 'sms' })),
      ).rejects.toThrow(AccessDeniedError);
    }
  });

  it('lets no value leave that the message does not use, or that looks sensitive', async () => {
    const map = (variables: string[]) =>
      as('hradmin', (s) =>
        saveChannelTemplate(s, {
          eventKey: partial.key,
          channel: 'sms',
          templateId: 'partial-1',
          variables,
        }),
      );
    await expect(map(['hidden'])).rejects.toMatchObject({
      code: 'errors.notifications.unknownVariable',
    });
    await map(['shown']);
    const handed = fake('sms', undefined, true);
    await system((s) =>
      notify(s, { event: partial, recipients: [t.userId('hrexec')], vars: { shown: 'Monday' } }),
    );
    const { id } = await rowOf('sms');
    await db
      .update(notificationDeliveryExtras)
      .set({ templateVars: { shown: '123456789012' } })
      .where(eq(notificationDeliveryExtras.deliveryId, id));
    expect(await deliverNotification(db, id, production)).toBe('not_sent');
    expect(handed).toEqual([]);
    expect((await rowOf('sms')).lastError).toBe(SENSITIVE_VALUE_REASON);
  });

  it('keeps for a template only the values of the words the message uses', async () => {
    await system((s) =>
      notify(s, {
        event: partial,
        recipients: [t.userId('hrexec')],
        vars: { shown: 'Monday', hidden: 'words nobody sends' },
      }),
    );
    const [extras] = await db
      .select()
      .from(notificationDeliveryExtras)
      .where(eq(notificationDeliveryExtras.deliveryId, (await rowOf('sms')).id));
    expect(extras!.templateVars).toEqual({ shown: 'Monday' });
  });

  it('shows another organisation nothing of the new tables', async () => {
    await as('hradmin', (s) =>
      saveChannelTemplate(s, {
        eventKey: reminder.key,
        channel: 'sms',
        templateId: 'isolation-1',
        variables: ['who'],
      }),
    );
    await send('hrexec');
    await as('interviewer', (s) => issueCalendarFeed(s));
    await db
      .insert(notificationChannelStates)
      .values({ orgId: t.orgId, channel: 'whatsapp', reason: 'x', pausedAt: new Date() })
      .onConflictDoNothing();
    const [other] = await db
      .insert(orgs)
      .values({ slug: 'other-delivery', name: 'Other (invented)', timezone: 'Asia/Kolkata' })
      .returning();
    const seenBy = (orgId: string) =>
      withScope(db, systemActor(orgId), async (s) => [
        (await s.tx.select().from(notificationChannelTemplates)).length,
        (await s.tx.select().from(notificationDeliveryExtras)).length,
        (await s.tx.select().from(notificationChannelStates)).length,
        (await s.tx.select().from(calendarFeeds)).length,
      ]);
    for (const count of await seenBy(t.orgId)) expect(count).toBeGreaterThan(0);
    expect(await seenBy(other!.id)).toEqual([0, 0, 0, 0]);
  });

  it('leaves messages of a confidential matter off the screen altogether', async () => {
    fake('email', new DeliveryError('The mail server rejected the message (554).', 'message'));
    await send('hrexec');
    const row = await rowOf('email');
    await deliverNotification(db, row.id, production);
    await db
      .update(notificationDeliveries)
      .set({ eventKey: 'helpdesk.confidential.update' })
      .where(eq(notificationDeliveries.id, row.id));
    const overview = await as('hradmin', (s) => messageDeliveryOverview(s));
    expect(overview.find((c) => c.channel === 'email')).toMatchObject({
      notSent: [],
      failedByReason: [],
      confidentialFailed: 1,
    });
    await expect(as('hradmin', (s) => resendDelivery(s, row.id))).rejects.toThrow();
  });

  it('names a candidate with no login as a candidate, not as the recruiter who wrote', async () => {
    fake('email');
    await send('hrexec');
    await db.update(notificationDeliveries).set({ eventKey: 'recruitment.candidate.message' });
    await deliver((await rowOf('email')).id);
    const overview = await as('hradmin', (s) => messageDeliveryOverview(s));
    expect(overview.find((c) => c.channel === 'email')!.sent[0]!.person).toBeNull();
  });

  it('refuses a template that names something the message does not have', async () => {
    for (const bad of [
      { templateId: 'ok-1', variables: ['salary'] },
      { templateId: 'ok\r\nx: 1', variables: [] },
    ]) {
      await expect(
        as('hradmin', (s) =>
          saveChannelTemplate(s, { eventKey: reminder.key, channel: 'sms', ...bad }),
        ),
      ).rejects.toThrow();
    }
  });

  it('sends a test message to the signed-in person only, and only where it can go', async () => {
    const attempt = (channel: ExternalChannel, setup: 'ready' | 'not_set_up' | 'demo') =>
      as('admin', (s) => sendTestMessage(s, { channel, setup }));
    await expect(attempt('email', 'not_set_up')).rejects.toMatchObject({
      code: 'errors.notifications.notSetUp',
    });
    await expect(attempt('email', 'demo')).rejects.toMatchObject({
      code: 'errors.notifications.demo',
    });
    await expect(attempt('sms', 'ready')).rejects.toMatchObject({
      code: 'errors.notifications.noTemplate',
    });
    for (let i = 0; i < 5; i += 1) await attempt('email', 'ready');
    await expect(attempt('email', 'ready')).rejects.toMatchObject({
      code: 'errors.notifications.testLimit',
    });
    const rows = await db.select().from(notificationDeliveries);
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((r) => `${r.destination} ${r.eventKey} ${r.status}`))).toEqual(
      new Set([`${t.email('admin')} ${TEST_EVENT_KEY} queued`]),
    );
  });

  describe('calendar feed address', () => {
    const issue = (who = 'hrexec') => as(who, (s) => issueCalendarFeed(s));
    const find = (token: string) => findCalendarFeed(db, token);
    const feedRows = () =>
      db
        .select()
        .from(calendarFeeds)
        .where(eq(calendarFeeds.userId, t.userId('hrexec')));

    it('stores only the hash, and renewing or turning off stops the old address at once', async () => {
      const first = (await issue()).token;
      expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const [row] = await feedRows();
      expect(row!.tokenHash).toBe(hashCalendarToken(first));
      expect(JSON.stringify(row)).not.toContain(first);
      expect(await find(first)).toEqual({ orgId: t.orgId, userId: t.userId('hrexec') });

      const second = (await issue()).token;
      expect(await find(first)).toBeNull();
      expect(await find(second)).not.toBeNull();

      await as('hrexec', (s) => turnOffCalendarFeed(s));
      expect(await find(second)).toBeNull();
      expect(await as('hrexec', (s) => calendarFeedStatus(s))).toEqual({
        issuedAt: null,
        ended: null,
      });

      const entries = await db
        .select()
        .from(auditLog)
        .where(
          and(eq(auditLog.entityType, 'core.user'), eq(auditLog.entityId, t.userId('hrexec'))),
        );
      const actions = entries.map((e) => e.action).filter((a) => a.startsWith('calendar.'));
      expect(actions.sort()).toEqual([
        'calendar.feed.off',
        'calendar.feed.on',
        'calendar.feed.renew',
      ]);
      const logged = JSON.stringify(entries, (_k, v) => (typeof v === 'bigint' ? String(v) : v));
      for (const token of [first, second]) {
        expect(logged).not.toContain(token);
        expect(logged).not.toContain(hashCalendarToken(token));
      }
    });

    it('is not offered to a candidate', async () => {
      await expect(issue('candidate')).rejects.toThrow(AccessDeniedError);
    });

    it('stops after someone signed the login out everywhere', async () => {
      const { token } = await issue();
      await db.insert(accessChanges).values({
        orgId: t.orgId,
        targetUserId: t.userId('hrexec'),
        kind: 'end_sessions',
        status: 'applied',
        proposedBy: t.userId('admin'),
        appliedAt: new Date(Date.now() + 1000),
        createdAt: new Date(),
      });
      expect(await find(token)).toBeNull();
      // The Security page says the same, so the person knows to make a new one.
      expect(await as('hrexec', (s) => calendarFeedStatus(s))).toMatchObject({
        issuedAt: null,
        ended: { by: 'end_sessions' },
      });
    });

    it('ends with the login when it is disabled, and stays ended when it is enabled again', async () => {
      const { token } = await issue('employee');
      const other = (await issue('director')).token;
      // Disabled the way the application does it: in a scoped transaction, under row security. An
      // ordinary login: a guarded one needs a change approved by a second person.
      const status = (value: 'active' | 'disabled') =>
        system(async (s) => {
          const role = await s.tx.execute<{ role: string }>(sql`select current_user as role`);
          expect(role.rows[0]!.role).toBe('solarhr_app');
          await s.tx
            .update(users)
            .set({ status: value })
            .where(eq(users.id, t.userId('employee')));
        });
      const rowOfFeed = async () =>
        (
          await db
            .select()
            .from(calendarFeeds)
            .where(eq(calendarFeeds.userId, t.userId('employee')))
        )[0]!;
      await status('active');
      expect((await rowOfFeed()).endedAt).toBeNull();
      await status('disabled');
      expect(await rowOfFeed()).toMatchObject({ endedBy: 'login_disabled' });
      expect(await find(token)).toBeNull();
      await status('active');
      expect(await find(token)).toBeNull();
      expect(await as('employee', (s) => calendarFeedStatus(s))).toMatchObject({
        issuedAt: null,
        ended: { by: 'disable' },
      });
      // The trigger does that one thing: nobody else's address is touched.
      expect(await find(other)).not.toBeNull();
    });

    it.each(['recover', 'disable', 'reset_two_factor', 'change_phone', 'change_email'] as const)(
      'is not opened after a %s applied to the login, whatever else was missed',
      async (kind) => {
        const { token } = await issue('hradmin');
        expect(await find(token)).not.toBeNull();
        // Just after the address was made, and so before the next one is.
        const [feed] = await db
          .select()
          .from(calendarFeeds)
          .where(eq(calendarFeeds.userId, t.userId('hradmin')));
        await db.insert(accessChanges).values({
          orgId: t.orgId,
          targetUserId: t.userId('hradmin'),
          kind,
          status: 'applied',
          proposedBy: t.userId('admin'),
          appliedAt: new Date(feed!.issuedAt.getTime() + 1),
          createdAt: new Date(),
        });
        expect(await find(token)).toBeNull();
        expect(await as('hradmin', (s) => calendarFeedStatus(s))).toMatchObject({
          issuedAt: null,
          ended: { by: kind },
        });
      },
    );

    it('opens nothing for a candidate or for a login that is not active', async () => {
      const token = 'c'.repeat(43);
      await db.insert(calendarFeeds).values({
        orgId: t.orgId,
        userId: t.userId('candidate'),
        tokenHash: hashCalendarToken(token),
        issuedAt: new Date(),
      });
      expect(await find(token)).toBeNull();

      const director = (await issue('director')).token;
      const status = (value: 'active' | 'disabled') =>
        db
          .update(users)
          .set({ status: value })
          .where(eq(users.id, t.userId('director')));
      await status('disabled');
      // Even with the trigger's mark taken off, the login itself is checked.
      await db
        .update(calendarFeeds)
        .set({ endedAt: null, endedBy: null })
        .where(eq(calendarFeeds.userId, t.userId('director')));
      expect(await find(director)).toBeNull();
      await status('active');
    });

    it('tells the person in the app every time an address is made', async () => {
      const told = async () =>
        (
          await db
            .select()
            .from(notifications)
            .where(
              and(
                eq(notifications.userId, t.userId('manager')),
                eq(notifications.eventKey, 'core.calendar.feed_issued'),
              ),
            )
        ).length;
      await issue('manager');
      await issue('manager');
      expect(await told()).toBe(2);
    });
  });
});
