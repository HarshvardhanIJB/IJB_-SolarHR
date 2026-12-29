import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  accessChanges,
  auditLog,
  calendarFeeds,
  notificationDeliveries,
  users,
  type Database,
} from '@solarhr/db';
import { systemActor } from '../access/actor';
import { withScope, type ScopedSession } from '../access/scope';
import { AccessDeniedError } from '../errors';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import {
  messageDeliveryOverview,
  saveChannelTemplate,
  sendTestMessage,
  TEST_EVENT_KEY,
} from './admin';
import {
  calendarFeedStatus,
  findCalendarFeed,
  hashCalendarToken,
  issueCalendarFeed,
  turnOffCalendarFeed,
} from './calendar-feed';
import {
  DeliveryError,
  registerChannelSender,
  resetChannelSenders,
  type ExternalChannel,
  type OutgoingMessage,
} from './channels';
import {
  deliverNotification,
  dispatchQueuedDeliveries,
  EMPTY_VALUE_REASON,
  LOST_JOB_REASON,
  NO_TEMPLATE_REASON,
  notSetUpReason,
} from './delivery';
import { defineNotificationEvent } from './events';
import { notify } from './service';

const gate = await databaseTestGate();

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
  });
  afterAll(() => t?.drop());
  afterEach(async () => {
    resetChannelSenders();
    await db.delete(notificationDeliveries);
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
      new DeliveryError('The mail server refused the recipient’s address (550).', true),
    );
    fake('sms', new DeliveryError('The gateway could not be reached securely.', false));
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
    expect(await deliverNotification(db, row.id, production)).toBe('skipped');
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
    expect(await deliverNotification(db, (await rowOf('sms')).id, production)).toBe('skipped');
    expect(handed).toEqual([]);
    expect(await rowOf('sms')).toMatchObject({ status: 'failed', lastError: EMPTY_VALUE_REASON });
  });

  it('does not leave a delivery whose job was lost waiting for ever', async () => {
    fake('email');
    await send('hrexec');
    const dispatch = (now: Date) =>
      dispatchQueuedDeliveries(db, {
        ...production,
        now: () => now,
        enqueue: async () => undefined,
      });
    await dispatch(new Date());
    expect((await rowOf('email')).status).toBe('dispatched');
    await dispatch(new Date(Date.now() + 25 * 60 * 60 * 1000));
    expect(await rowOf('email')).toMatchObject({ status: 'failed', lastError: LOST_JOB_REASON });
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
    fake('email', new DeliveryError('The mail server rejected the message (554).', true));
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
    }
  });

  it('leaves messages of a confidential matter off the screen altogether', async () => {
    fake('email', new DeliveryError('The mail server rejected the message (554).', true));
    await send('hrexec');
    const row = await rowOf('email');
    await deliverNotification(db, row.id, production);
    await db
      .update(notificationDeliveries)
      .set({ eventKey: 'helpdesk.confidential.update' })
      .where(eq(notificationDeliveries.id, row.id));
    const overview = await as('hradmin', (s) => messageDeliveryOverview(s));
    expect(overview.find((c) => c.channel === 'email')!.notSent).toEqual([]);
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
      expect(await as('hrexec', (s) => calendarFeedStatus(s))).toEqual({ issuedAt: null });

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
      expect(await as('hrexec', (s) => calendarFeedStatus(s))).toEqual({ issuedAt: null });
    });

    it('is deleted when the login is disabled, and stays dead when it is enabled again', async () => {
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
      const rowsOf = (who: string) =>
        db
          .select()
          .from(calendarFeeds)
          .where(eq(calendarFeeds.userId, t.userId(who)));
      await status('active');
      expect(await rowsOf('employee')).toHaveLength(1);
      await status('disabled');
      expect(await rowsOf('employee')).toEqual([]);
      expect(await find(token)).toBeNull();
      await status('active');
      expect(await find(token)).toBeNull();
      // The trigger does that one thing: nobody else's address is touched.
      expect(await find(other)).not.toBeNull();
    });
  });
});
