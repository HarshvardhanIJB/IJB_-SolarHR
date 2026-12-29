import { and, asc, count, desc, eq, gte, inArray, like, notLike, sql } from '@solarhr/db/orm';
import {
  notificationChannelStates,
  notificationChannelTemplates,
  notificationDeliveries,
  notificationDeliveryExtras,
  notificationPreferences,
  users,
} from '@solarhr/db';
import type { ScopedSession } from '../access/scope';
import { requireOrgWide, withOwnerRights } from '../auth/admin/shared';
import { consumeRateLimit } from '../auth/rate-limit';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import type { ExternalChannel } from './channels';
import { externalChannels, type ChannelSetup } from './config';
import {
  EMPTY_VALUE_REASON,
  insideWaitWindow,
  NO_TEMPLATE_REASON,
  pauseInForce,
  SENSITIVE_VALUE_REASON,
  STOPPED_REASON,
  STOPPED_UNCONFIRMED_REASON,
  TEST_EVENT_KEY,
} from './delivery-rules';
import {
  effectiveChannels,
  listNotificationEvents,
  offeredChannels,
  placeholdersOf,
} from './events';
import { assertNoSensitiveText } from './guard';
import { resolveText } from './messages';
import { DELIVERY_MAX_ATTEMPTS, notificationPermissions } from './service';

/*
 * What an administrator sees and sets about message delivery: each channel's recent results, the
 * template registered for each event on SMS and WhatsApp, and a test message to themselves.
 * Needs `notifications.template.manage` organisation-wide. No setting of a provider is read or
 * written here, and addresses and numbers are shown only in part. What a message was about is not
 * shown, and messages of a confidential matter are left out altogether: that somebody was written to
 * about one says they are a party to it.
 */

/** Events of confidential matters (`helpdesk.confidential.update`). */
const CONFIDENTIAL_EVENTS = '%.confidential.%';

const TEST_SUBJECT = 'SolarHR test message';
const TEST_BODY = 'This is a test message from SolarHR. Nothing needs doing.';
const TESTS_PER_HOUR = 5;
/** A message a recruiter wrote; its row belongs to the sender when the candidate has no login. */
const CANDIDATE_MESSAGE_EVENT = 'recruitment.candidate.message';
/** How far back the counts of failures look. */
const COUNT_DAYS = 7;
const FILTERED_LIMIT = 50;
/** A message still waiting after this long on a channel that is set up points at the worker. */
const STALLED_MINUTES = 10;
const WAITING_LIMIT = 20;

export type GatewayChannel = 'sms' | 'whatsapp';

const manage = (s: ScopedSession) =>
  requireOrgWide(s.actor, notificationPermissions['notifications.template.manage']);

export interface TemplatableEvent {
  key: string;
  /** The built-in title, placeholders and all. */
  title: string;
  channels: GatewayChannel[];
  variables: string[];
}

/** Every event that may go by SMS or WhatsApp, and the test message. */
export function templatableEvents(): TemplatableEvent[] {
  const events = listNotificationEvents().flatMap((event) => {
    const channels = offeredChannels(event).filter(
      (channel): channel is GatewayChannel => channel === 'sms' || channel === 'whatsapp',
    );
    return channels.length
      ? [
          {
            key: event.key,
            title: resolveText(event.titleKey),
            channels,
            // Only what the message's own wording uses: nothing else may be sent out.
            variables: [
              ...new Set(
                placeholdersOf(`${resolveText(event.titleKey)} ${resolveText(event.bodyKey)}`),
              ),
            ],
          },
        ]
      : [];
  });
  return [
    { key: TEST_EVENT_KEY, title: TEST_SUBJECT, channels: ['sms', 'whatsapp'], variables: [] },
    ...events.sort((a, b) => a.key.localeCompare(b.key)),
  ];
}

export async function listChannelTemplates(s: ScopedSession) {
  manage(s);
  return s.tx
    .select({
      eventKey: notificationChannelTemplates.eventKey,
      channel: notificationChannelTemplates.channel,
      templateId: notificationChannelTemplates.templateId,
      variables: notificationChannelTemplates.variables,
    })
    .from(notificationChannelTemplates)
    .where(eq(notificationChannelTemplates.orgId, s.actor.orgId));
}

const templateOf = (s: ScopedSession, eventKey: string, channel: GatewayChannel) =>
  and(
    eq(notificationChannelTemplates.orgId, s.actor.orgId),
    eq(notificationChannelTemplates.eventKey, eventKey),
    eq(notificationChannelTemplates.channel, channel),
  );

export async function saveChannelTemplate(
  s: ScopedSession,
  input: { eventKey: string; channel: GatewayChannel; templateId: string; variables: string[] },
): Promise<void> {
  manage(s);
  const event = templatableEvents().find((e) => e.key === input.eventKey);
  if (!event?.channels.includes(input.channel)) {
    throw new ValidationError('errors.notifications.channelNotOffered');
  }
  const templateId = input.templateId.trim();
  if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(templateId)) {
    throw new ValidationError('errors.notifications.templateId');
  }
  if (input.variables.length > 20 || input.variables.some((v) => !event.variables.includes(v))) {
    throw new ValidationError('errors.notifications.unknownVariable');
  }
  const [before] = await s.tx
    .select()
    .from(notificationChannelTemplates)
    .where(templateOf(s, event.key, input.channel));
  const [row] = await s.tx
    .insert(notificationChannelTemplates)
    .values({
      orgId: s.actor.orgId,
      eventKey: event.key,
      channel: input.channel,
      templateId,
      variables: input.variables,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .onConflictDoUpdate({
      target: [
        notificationChannelTemplates.orgId,
        notificationChannelTemplates.eventKey,
        notificationChannelTemplates.channel,
      ],
      set: {
        templateId,
        variables: input.variables,
        updatedBy: s.actor.userId,
        updatedAt: sql`now()`,
      },
    })
    .returning();
  await s.audit({
    action: 'notifications.channel_template.save',
    entityType: 'notifications.channel_template',
    entityId: row!.id,
    ...(before ? { before: { templateId: before.templateId, variables: before.variables } } : {}),
    after: { eventKey: event.key, channel: input.channel, templateId, variables: input.variables },
  });
}

export async function removeChannelTemplate(
  s: ScopedSession,
  input: { eventKey: string; channel: GatewayChannel },
): Promise<void> {
  manage(s);
  const [row] = await s.tx
    .delete(notificationChannelTemplates)
    .where(templateOf(s, input.eventKey, input.channel))
    .returning();
  if (!row) return;
  await s.audit({
    action: 'notifications.channel_template.remove',
    entityType: 'notifications.channel_template',
    entityId: row.id,
    before: { eventKey: row.eventKey, channel: row.channel, templateId: row.templateId },
  });
}

/** Enough of an address or number to recognise it, never all of it. */
export function maskDestination(destination: string): string {
  const at = destination.lastIndexOf('@');
  if (at > 0) return `${destination.slice(0, 1)}•••${destination.slice(at)}`;
  return `••••••${destination.slice(-4)}`;
}

export interface DeliveryLine {
  id: string;
  at: Date;
  /** Null: a candidate. */
  person: string | null;
  to: string;
  /** Sent; never left; refused; or nobody can say. */
  result: 'sent' | 'not_sent' | 'failed' | 'unconfirmed';
  reason: string | null;
  /** A failed delivery still inside its three days. */
  canResend: boolean;
}

/** A delivery still in the queue, so that one that is stuck can be seen and ended. */
export interface WaitingLine {
  id: string;
  since: Date;
  person: string | null;
  to: string;
  /** What kind of notice it is, in words. */
  event: string;
}

export interface ChannelOverview {
  channel: ExternalChannel;
  waiting: number;
  /** The oldest of those waiting; never those of a confidential matter. */
  waitingLines: WaitingLine[];
  /** When a test message was last confirmed; null: this channel has not been shown to work. */
  testConfirmedAt: Date | null;
  /** The newest failure, shown beside it: a test confirmed long ago says nothing about today. */
  lastFailure: { at: Date; reason: string } | null;
  /** Of those waiting, the ones queued more than ten minutes ago. */
  stalled: number;
  /** Set while the channel is held back because of our setup or an outage. */
  pause: { reason: string; since: Date; resumeAfter: Date | null } | null;
  sent: DeliveryLine[];
  notSent: DeliveryLine[];
  /** Failures of the last seven days by reason, confidential matters aside. */
  failedByReason: { reason: string; count: number }[];
  /** Failures of the last seven days on confidential matters: a number and nothing else. */
  confidentialFailed: number;
}

const resultOf = (status: 'sent' | 'failed', reason: string | null): DeliveryLine['result'] => {
  if (status === 'sent') return 'sent';
  if (reason?.startsWith('Not confirmed')) return 'unconfirmed';
  const never = [NO_TEMPLATE_REASON, EMPTY_VALUE_REASON, SENSITIVE_VALUE_REASON];
  return reason?.startsWith('Not sent') || never.includes(reason ?? '') ? 'not_sent' : 'failed';
};

/** A notice's kind in words, its blanks left open. */
function eventLabel(key: string): string {
  if (key === TEST_EVENT_KEY) return 'Test message';
  if (key === CANDIDATE_MESSAGE_EVENT) return 'A message to a candidate';
  const event = listNotificationEvents().find((e) => e.key === key);
  return event ? resolveText(event.titleKey).replace(/\{\{\s*\w+\s*\}\}/g, '…') : key;
}

async function waitingLines(s: ScopedSession, channel: ExternalChannel): Promise<WaitingLine[]> {
  const rows = await s.tx
    .select({ d: notificationDeliveries, person: users.name, userType: users.userType })
    .from(notificationDeliveries)
    .innerJoin(users, eq(users.id, notificationDeliveries.userId))
    .where(
      and(
        eq(notificationDeliveries.orgId, s.actor.orgId),
        eq(notificationDeliveries.channel, channel),
        inArray(notificationDeliveries.status, ['queued', 'dispatched']),
        notLike(notificationDeliveries.eventKey, CONFIDENTIAL_EVENTS),
      ),
    )
    .orderBy(asc(notificationDeliveries.createdAt))
    .limit(WAITING_LIMIT);
  return rows.map(({ d, person, userType }) => ({
    id: d.id,
    since: d.createdAt,
    person: d.eventKey === CANDIDATE_MESSAGE_EVENT && userType === 'staff' ? null : person,
    to: maskDestination(d.destination),
    event: eventLabel(d.eventKey),
  }));
}

/** The newest deliveries of a channel with one outcome; never those of a confidential matter. */
async function lines(
  s: ScopedSession,
  channel: ExternalChannel,
  status: 'sent' | 'failed',
  limit: number,
  reason?: string,
): Promise<DeliveryLine[]> {
  const rows = await s.tx
    .select({ d: notificationDeliveries, person: users.name, userType: users.userType })
    .from(notificationDeliveries)
    .innerJoin(users, eq(users.id, notificationDeliveries.userId))
    .where(
      and(
        eq(notificationDeliveries.orgId, s.actor.orgId),
        eq(notificationDeliveries.channel, channel),
        eq(notificationDeliveries.status, status),
        notLike(notificationDeliveries.eventKey, CONFIDENTIAL_EVENTS),
        reason === undefined ? undefined : eq(notificationDeliveries.lastError, reason),
      ),
    )
    .orderBy(desc(notificationDeliveries.updatedAt))
    .limit(limit);
  const now = new Date();
  return rows.map(({ d, person, userType }): DeliveryLine => ({
    id: d.id,
    at: d.updatedAt,
    person: d.eventKey === CANDIDATE_MESSAGE_EVENT && userType === 'staff' ? null : person,
    to: maskDestination(d.destination),
    result: resultOf(status, d.lastError),
    reason: status === 'sent' ? null : d.lastError,
    canResend: status === 'failed' && insideWaitWindow(d.createdAt, now),
  }));
}

export async function messageDeliveryOverview(s: ScopedSession): Promise<ChannelOverview[]> {
  manage(s);
  const orgId = s.actor.orgId;
  const since = new Date(Date.now() - COUNT_DAYS * 24 * 60 * 60 * 1000);
  const paused = await s.tx
    .select()
    .from(notificationChannelStates)
    .where(and(eq(notificationChannelStates.orgId, orgId), pauseInForce(new Date())));
  const states = await s.tx
    .select()
    .from(notificationChannelStates)
    .where(eq(notificationChannelStates.orgId, orgId));
  const result: ChannelOverview[] = [];
  for (const channel of externalChannels) {
    const ofChannel = and(
      eq(notificationDeliveries.orgId, orgId),
      eq(notificationDeliveries.channel, channel),
    );
    const [waiting] = await s.tx
      .select({
        value: count(),
        stalled:
          sql<number>`count(*) filter (where ${notificationDeliveries.createdAt} < now() - make_interval(mins => ${STALLED_MINUTES}))`.mapWith(
            Number,
          ),
      })
      .from(notificationDeliveries)
      .where(and(ofChannel, inArray(notificationDeliveries.status, ['queued', 'dispatched'])));
    const recentFailure = and(
      ofChannel,
      eq(notificationDeliveries.status, 'failed'),
      gte(notificationDeliveries.updatedAt, since),
    );
    const byReason = await s.tx
      .select({ reason: notificationDeliveries.lastError, value: count() })
      .from(notificationDeliveries)
      .where(and(recentFailure, notLike(notificationDeliveries.eventKey, CONFIDENTIAL_EVENTS)))
      .groupBy(notificationDeliveries.lastError);
    const [confidential] = await s.tx
      .select({ value: count() })
      .from(notificationDeliveries)
      .where(and(recentFailure, like(notificationDeliveries.eventKey, CONFIDENTIAL_EVENTS)));
    const pause = paused.find((p) => p.channel === channel);
    result.push({
      channel,
      waiting: waiting?.value ?? 0,
      stalled: waiting?.stalled ?? 0,
      waitingLines: await waitingLines(s, channel),
      testConfirmedAt: states.find((p) => p.channel === channel)?.testConfirmedAt ?? null,
      lastFailure: await lines(s, channel, 'failed', 1).then(([line]) =>
        line ? { at: line.at, reason: line.reason ?? '' } : null,
      ),
      pause: pause
        ? { reason: pause.reason ?? '', since: pause.pausedAt!, resumeAfter: pause.resumeAfter }
        : null,
      sent: await lines(s, channel, 'sent', 5),
      notSent: await lines(s, channel, 'failed', 10),
      failedByReason: byReason
        .map((row) => ({ reason: row.reason ?? '', count: row.value }))
        .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
      confidentialFailed: confidential?.value ?? 0,
    });
  }
  return result;
}

/** The newest failures of a channel that have one reason. */
export async function failedDeliveries(
  s: ScopedSession,
  input: { channel: ExternalChannel; reason: string },
): Promise<DeliveryLine[]> {
  manage(s);
  return lines(s, input.channel, 'failed', FILTERED_LIMIT, input.reason);
}

/**
 * A module's own check before one of its messages is sent again: it throws to refuse. Core cannot
 * know, for one, whether a candidate has since withdrawn consent.
 */
export type ResendCheck = (s: ScopedSession, deliveryId: string) => Promise<void>;
const resendChecks = new Map<string, ResendCheck>();

export function registerResendCheck(eventKey: string, check: ResendCheck): void {
  resendChecks.set(eventKey, check);
}

/** What a first send would refuse: sensitive text, a login since closed, a channel switched off. */
async function assertMaySend(
  s: ScopedSession,
  row: typeof notificationDeliveries.$inferSelect,
): Promise<void> {
  if (row.subject) assertNoSensitiveText('subject', row.subject);
  assertNoSensitiveText('body', row.body);
  await resendChecks.get(row.eventKey)?.(s, row.id);
  if (row.eventKey === CANDIDATE_MESSAGE_EVENT) return;
  const [user] = await s.tx
    .select({ status: users.status })
    .from(users)
    .where(eq(users.id, row.userId));
  if (user?.status !== 'active') throw new ConflictError('errors.notifications.inactive');
  const event = listNotificationEvents().find((e) => e.key === row.eventKey);
  if (!event) return;
  const preferences = await s.tx
    .select()
    .from(notificationPreferences)
    .where(
      and(
        eq(notificationPreferences.orgId, s.actor.orgId),
        eq(notificationPreferences.userId, row.userId),
        eq(notificationPreferences.eventKey, event.key),
      ),
    );
  const on = effectiveChannels(event, new Map(preferences.map((p) => [p.channel, p.enabled])));
  if (!on.includes(row.channel)) throw new ConflictError('errors.notifications.switchedOff');
}

const ownDelivery = (s: ScopedSession, id: string) =>
  and(
    eq(notificationDeliveries.orgId, s.actor.orgId),
    eq(notificationDeliveries.id, id),
    notLike(notificationDeliveries.eventKey, CONFIDENTIAL_EVENTS),
  );

/**
 * Puts a failed delivery back in the queue, while it is inside its three days. One that may have
 * arrived is sent again only when the person says so.
 */
export async function resendDelivery(
  s: ScopedSession,
  id: string,
  options: { mayHaveArrived?: boolean } = {},
): Promise<void> {
  manage(s);
  const [row] = await s.tx
    .select()
    .from(notificationDeliveries)
    .where(and(ownDelivery(s, id), eq(notificationDeliveries.status, 'failed')))
    .for('update');
  if (!row) throw new NotFoundError();
  if (!insideWaitWindow(row.createdAt, new Date())) {
    throw new ConflictError('errors.notifications.tooOld');
  }
  if (row.lastError?.startsWith('Not confirmed') && !options.mayHaveArrived) {
    throw new ConflictError('errors.notifications.mayHaveArrived');
  }
  await assertMaySend(s, row);
  await s.tx
    .update(notificationDeliveries)
    .set({
      status: 'queued',
      attempts: 0,
      lastError: null,
      dispatchedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(notificationDeliveries.id, row.id));
  await s.tx
    .update(notificationDeliveryExtras)
    .set({ sendingSince: null, unconfirmed: 0, maybeSent: false, heldAt: null, requeues: 0 })
    .where(eq(notificationDeliveryExtras.deliveryId, row.id));
  await s.audit({
    action: 'notifications.delivery.resend',
    entityType: 'notifications.delivery',
    entityId: row.id,
    before: { status: 'failed', reason: row.lastError },
    after: { status: 'queued', channel: row.channel },
  });
}

/** Ends a waiting delivery by hand, so that one that is stuck holds nothing up. */
export async function stopDelivery(s: ScopedSession, id: string): Promise<void> {
  manage(s);
  // It stops being the channel's suspect first: the channel's row is locked before the delivery's.
  await s.tx
    .update(notificationChannelStates)
    .set({ suspectDeliveryId: null })
    .where(
      and(
        eq(notificationChannelStates.orgId, s.actor.orgId),
        eq(notificationChannelStates.suspectDeliveryId, id),
      ),
    );
  const [row] = await s.tx
    .select()
    .from(notificationDeliveries)
    .where(
      and(ownDelivery(s, id), inArray(notificationDeliveries.status, ['queued', 'dispatched'])),
    )
    .for('update');
  if (!row) throw new NotFoundError();
  const [extras] = await s.tx
    .select()
    .from(notificationDeliveryExtras)
    .where(eq(notificationDeliveryExtras.deliveryId, row.id));
  const gone = extras && (extras.sendingSince || extras.unconfirmed > 0 || extras.maybeSent);
  const reason = gone ? STOPPED_UNCONFIRMED_REASON : STOPPED_REASON;
  await s.tx
    .update(notificationDeliveries)
    .set({ status: 'failed', lastError: reason, updatedAt: new Date() })
    .where(eq(notificationDeliveries.id, row.id));
  await s.audit({
    action: 'notifications.delivery.stop',
    entityType: 'notifications.delivery',
    entityId: row.id,
    before: { status: row.status },
    after: { status: 'failed', reason, channel: row.channel },
  });
}

/**
 * Queues one test message to the signed-in person's own sign-in address or phone number, through
 * the same outbox as everything else. Refused where nothing would be sent.
 */
export async function sendTestMessage(
  s: ScopedSession,
  input: { channel: ExternalChannel; setup: ChannelSetup },
): Promise<void> {
  manage(s);
  const userId = s.actor.userId!;
  const orgId = s.actor.orgId;
  if (input.setup !== 'ready') {
    throw new ConflictError(
      input.setup === 'demo' ? 'errors.notifications.demo' : 'errors.notifications.notSetUp',
    );
  }
  const [me] = await s.tx
    .select({ email: users.email, phone: users.phoneNumber })
    .from(users)
    .where(and(eq(users.orgId, orgId), eq(users.id, userId)));
  const to = input.channel === 'email' ? me?.email : me?.phone;
  if (!to) throw new ConflictError('errors.notifications.noOwnAddress');
  const [template] =
    input.channel === 'email'
      ? []
      : await s.tx
          .select()
          .from(notificationChannelTemplates)
          .where(templateOf(s, TEST_EVENT_KEY, input.channel));
  if (input.channel !== 'email' && !template) {
    throw new ConflictError('errors.notifications.noTemplate');
  }
  // The counter table is closed to the application's database role.
  const limit = await withOwnerRights(s.tx, () =>
    consumeRateLimit(s.tx, orgId, `test-message:${userId}`, {
      window: 3600,
      max: TESTS_PER_HOUR,
    }),
  );
  if (!limit.allowed) throw new ConflictError('errors.notifications.testLimit');
  const [delivery] = await s.tx
    .insert(notificationDeliveries)
    .values({
      orgId,
      userId,
      eventKey: TEST_EVENT_KEY,
      channel: input.channel,
      destination: to,
      subject: input.channel === 'email' ? TEST_SUBJECT : null,
      body: TEST_BODY,
      maxAttempts: DELIVERY_MAX_ATTEMPTS,
    })
    .returning({ id: notificationDeliveries.id });
  await s.audit({
    action: 'notifications.test.send',
    entityType: 'notifications.delivery',
    entityId: delivery!.id,
    metadata: { channel: input.channel },
  });
}
