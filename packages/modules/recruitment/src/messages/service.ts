import { z } from 'zod';
import { and, asc, eq, sql } from '@solarhr/db/orm';
import {
  applicationPipeline,
  applications,
  candidateMessages,
  candidates,
  jobOpenings,
  messageTemplates,
  notificationDeliveries,
  openingStages,
  orgs,
  users,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import {
  addDeliveryCalendar,
  registerResendCheck,
  assertNoSensitiveText,
  ConflictError,
  DELIVERY_MAX_ATTEMPTS,
  getEnv,
  hasPermission,
  channelsRefusingFreeText,
  NotFoundError,
  ValidationError,
} from '@solarhr/core';
import { maskEmail, maskPhone } from '../applications/validate';
import { loadCandidate } from '../candidates/service';
import { forEachApplication } from '../pipeline/service';
import { recruitmentPermissions as p } from '../permissions';
import { applicationsMessageResource } from '../resources';
import {
  firstNameOf,
  MESSAGE_LIMITS,
  messageChannels,
  messagePurposes,
  missingFields,
  renderMerge,
  unknownPlaceholders,
  type MergeValues,
  type MessageChannel,
} from './merge-fields';

/*
 * REC-10 Messages to candidates from templates. Templates are data; merge fields come from an
 * allow-list; the server fills them from records, never from typed values. A message is queued
 * on the notification outbox of core (the worker sends it, with retries) and recorded on the
 * candidate's timeline with its delivery state. Message text never goes into an audit entry or a log.
 */

export const DELIVERY_EVENT_KEY = 'recruitment.candidate.message';

// ── templates ────────────────────────────────────────────────────────────────────────────────────

export interface MessageTemplateView {
  id: string;
  key: string;
  name: string;
  channel: MessageChannel;
  purpose: string;
  subject: string | null;
  body: string;
  active: boolean;
}

const toTemplate = (t: typeof messageTemplates.$inferSelect): MessageTemplateView => ({
  id: t.id,
  key: t.key,
  name: t.name,
  channel: t.channel as MessageChannel,
  purpose: t.purpose,
  subject: t.subject,
  body: t.body,
  active: t.active,
});

export async function listMessageTemplates(
  s: ScopedSession,
  opts: { all?: boolean | undefined; purpose?: string | undefined } = {},
): Promise<MessageTemplateView[]> {
  if (!hasPermission(s.actor, p['recruitment.application.read'])) throw new NotFoundError();
  const rows = await s.tx
    .select()
    .from(messageTemplates)
    .where(
      and(
        eq(messageTemplates.orgId, s.actor.orgId),
        opts.all ? undefined : eq(messageTemplates.active, true),
        opts.purpose ? eq(messageTemplates.purpose, opts.purpose) : undefined,
      ),
    )
    .orderBy(asc(messageTemplates.name));
  return rows.map(toTemplate);
}

export const templateInputSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    channel: z.enum(messageChannels),
    purpose: z.enum(messagePurposes),
    subject: z.string().trim().max(MESSAGE_LIMITS.subject).nullish(),
    body: z.string().trim().min(1).max(MESSAGE_LIMITS.email),
  })
  .superRefine((v, ctx) => {
    if (v.channel === 'email' && !v.subject) {
      ctx.addIssue({ code: 'custom', path: ['subject'], message: 'subjectRequired' });
    }
    if (v.channel === 'sms' && v.body.length > MESSAGE_LIMITS.sms) {
      ctx.addIssue({ code: 'custom', path: ['body'], message: 'smsTooLong' });
    }
  });
export type MessageTemplateInput = z.input<typeof templateInputSchema>;

export async function saveMessageTemplate(
  s: ScopedSession,
  id: string | null,
  raw: MessageTemplateInput,
): Promise<{ id: string }> {
  if (!hasPermission(s.actor, p['recruitment.pipeline.settings'])) throw new NotFoundError();
  const input = templateInputSchema.parse(raw);
  const unknown = unknownPlaceholders(input.subject, input.body);
  if (unknown.length > 0) throw new ValidationError('errors.pipeline.message.unknownField');
  const orgId = s.actor.orgId;
  const values = {
    name: input.name,
    channel: input.channel,
    purpose: input.purpose,
    subject: input.channel === 'email' ? (input.subject ?? null) : null,
    body: input.body,
  };
  {
    if (id) {
      const [row] = await s.tx
        .update(messageTemplates)
        .set({ ...values, updatedBy: s.actor.userId })
        .where(and(eq(messageTemplates.orgId, orgId), eq(messageTemplates.id, id)))
        .returning();
      if (!row) throw new NotFoundError();
      await s.audit({
        action: 'recruitment.message_template.update',
        entityType: 'recruitment.message_template',
        entityId: id,
        after: { name: input.name, channel: input.channel, purpose: input.purpose },
      });
      return { id };
    }
    const key = `${input.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 40)}_${Date.now().toString(36)}`;
    const [row] = await s.tx
      .insert(messageTemplates)
      .values({ orgId, key, ...values, createdBy: s.actor.userId, updatedBy: s.actor.userId })
      .returning();
    await s.audit({
      action: 'recruitment.message_template.create',
      entityType: 'recruitment.message_template',
      entityId: row!.id,
      after: { name: input.name, channel: input.channel, purpose: input.purpose },
    });
    return { id: row!.id };
  }
}

export async function setMessageTemplateActive(s: ScopedSession, id: string, active: boolean) {
  if (!hasPermission(s.actor, p['recruitment.pipeline.settings'])) throw new NotFoundError();
  const [row] = await s.tx
    .update(messageTemplates)
    .set({ active })
    .where(and(eq(messageTemplates.orgId, s.actor.orgId), eq(messageTemplates.id, id)))
    .returning();
  if (!row) throw new NotFoundError();
  await s.audit({
    action: 'recruitment.message_template.set_active',
    entityType: 'recruitment.message_template',
    entityId: id,
    after: { active },
  });
}

// ── recipients and rendering ─────────────────────────────────────────────────────────────────────

interface Recipient {
  candidateId: string;
  userId: string | null;
  fullName: string;
  phone: string | null;
  email: string | null;
  consentWithdrawn: boolean;
  applicationId: string | null;
  applicationNumber: string | null;
  openingId: string | null;
  openingTitle: string | null;
  stageName: string | null;
}

/** The person a message goes to, from an application or (for invitations) from a candidate. All checked against scope. */
async function resolveRecipient(
  s: ScopedSession,
  target: { applicationId?: string | undefined; candidateId?: string | undefined },
): Promise<Recipient> {
  if (target.applicationId) {
    const scope = await s.where(applicationsMessageResource, p['recruitment.message.send']);
    const [row] = await s.tx
      .select({
        a: applications,
        candidate: candidates,
        title: jobOpenings.publicTitle,
        stage: openingStages.name,
      })
      .from(applications)
      .innerJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
      .innerJoin(candidates, eq(candidates.id, applicationPipeline.candidateId))
      .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
      .innerJoin(openingStages, eq(openingStages.id, applicationPipeline.stageId))
      .where(and(scope, eq(applications.id, target.applicationId)));
    if (!row) throw new NotFoundError();
    return {
      candidateId: row.candidate.id,
      userId: row.a.candidateUserId ?? row.candidate.userId,
      fullName: row.a.fullName,
      phone: row.a.phone,
      email: row.a.email,
      consentWithdrawn: row.candidate.consentWithdrawnAt !== null,
      applicationId: row.a.id,
      applicationNumber: row.a.number,
      openingId: row.a.openingId,
      openingTitle: row.title,
      stageName: row.stage,
    };
  }
  if (!target.candidateId) throw new ValidationError('errors.pipeline.message.target');
  const { row } = await loadCandidate(s, target.candidateId, p['recruitment.message.send']);
  return {
    candidateId: row.id,
    userId: row.userId,
    fullName: row.fullName,
    phone: row.phone,
    email: row.email,
    consentWithdrawn: row.consentWithdrawnAt !== null,
    applicationId: null,
    applicationNumber: null,
    openingId: null,
    openingTitle: null,
    stageName: null,
  };
}

async function mergeValuesFor(
  s: ScopedSession,
  recipient: Recipient,
  openingId: string | undefined,
): Promise<{ values: MergeValues; openingId: string | null }> {
  const orgId = s.actor.orgId;
  const [org] = await s.tx.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, orgId));
  const [sender] = await s.tx
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, s.actor.userId ?? ''));
  const values: MergeValues = {
    candidateName: recipient.fullName,
    firstName: firstNameOf(recipient.fullName),
    senderName: sender?.name ?? '',
    companyName: org?.name ?? '',
  };
  if (recipient.applicationNumber) values.applicationNumber = recipient.applicationNumber;
  if (recipient.stageName) values.stageName = recipient.stageName;
  if (recipient.openingTitle) values.openingTitle = recipient.openingTitle;
  let usedOpening = recipient.openingId;
  if (openingId) {
    // An invitation points at a published opening.
    const [opening] = await s.tx
      .select({
        id: jobOpenings.id,
        title: jobOpenings.publicTitle,
        slug: jobOpenings.slug,
        status: jobOpenings.status,
      })
      .from(jobOpenings)
      .where(and(eq(jobOpenings.orgId, orgId), eq(jobOpenings.id, openingId)));
    if (!opening || opening.status !== 'published' || !opening.slug) {
      throw new ValidationError('errors.pipeline.message.openingNotPublished');
    }
    values.openingTitle = opening.title;
    values.applyLink = `${getEnv().APP_URL.replace(/\/$/, '')}/careers/${opening.slug}`;
    usedOpening = opening.id;
  }
  return { values, openingId: usedOpening };
}

export const messageTargetSchema = z.object({
  applicationId: z.uuid().optional(),
  candidateId: z.uuid().optional(),
  templateId: z.uuid(),
  /** The opening an invitation points at. */
  openingId: z.uuid().optional(),
});
export type MessageTargetInput = z.input<typeof messageTargetSchema>;

export interface MessagePreview {
  channel: MessageChannel;
  purpose: string;
  subject: string | null;
  body: string;
  destinationMasked: string | null;
  warnings: {
    missingFields: string[];
    noAddress: boolean;
    consentWithdrawn: boolean;
    tooLong: boolean;
  };
}

async function prepare(s: ScopedSession, raw: MessageTargetInput, extra: MergeValues = {}) {
  const input = messageTargetSchema.parse(raw);
  const [template] = await s.tx
    .select()
    .from(messageTemplates)
    .where(
      and(
        eq(messageTemplates.orgId, s.actor.orgId),
        eq(messageTemplates.id, input.templateId),
        eq(messageTemplates.active, true),
      ),
    );
  if (!template) throw new NotFoundError();
  const recipient = await resolveRecipient(s, input);
  const { values: base, openingId } = await mergeValuesFor(s, recipient, input.openingId);
  // Values the interview and assessment services computed from their own records.
  const values: MergeValues = { ...base, ...extra };
  const channel = template.channel as MessageChannel;
  const body = renderMerge(template.body, values).trim();
  const subject =
    channel === 'email' && template.subject ? renderMerge(template.subject, values).trim() : null;
  const destination = channel === 'email' ? recipient.email : recipient.phone;
  const missing = [
    ...new Set([
      ...missingFields(template.body, values),
      ...missingFields(template.subject ?? '', values),
    ]),
  ];
  return { template, recipient, values, openingId, channel, body, subject, destination, missing };
}

/** What would be sent, before sending: rendered text, masked address and warnings. */
export async function previewMessage(
  s: ScopedSession,
  raw: MessageTargetInput,
): Promise<MessagePreview> {
  const x = await prepare(s, raw);
  return {
    channel: x.channel,
    purpose: x.template.purpose,
    subject: x.subject,
    body: x.body,
    destinationMasked: x.destination
      ? x.channel === 'email'
        ? maskEmail(x.destination)
        : maskPhone(x.destination)
      : null,
    warnings: {
      missingFields: x.missing,
      noAddress: !x.destination,
      consentWithdrawn: x.recipient.consentWithdrawn,
      tooLong: x.channel === 'sms' && x.body.length > MESSAGE_LIMITS.sms,
    },
  };
}

export interface SentMessage {
  messageId: string;
  deliveryId: string;
}

/** A candidate message sent again is held to the rule of the first time: consent still given. */
registerResendCheck(DELIVERY_EVENT_KEY, async (s, deliveryId) => {
  const [row] = await s.tx
    .select({ withdrawn: candidates.consentWithdrawnAt })
    .from(candidateMessages)
    .innerJoin(candidates, eq(candidates.id, candidateMessages.candidateId))
    .where(eq(candidateMessages.deliveryId, deliveryId));
  if (row?.withdrawn) throw new ConflictError('errors.pipeline.message.consentWithdrawn');
});

/** Queues one message and records it on the candidate's timeline. */
export async function sendMessage(
  s: ScopedSession,
  raw: MessageTargetInput,
  extra: MergeValues = {},
  /** A calendar file that goes with the message when it is an e-mail. */
  calendar?: { filename: string; content: string },
): Promise<SentMessage> {
  const x = await prepare(s, raw, extra);
  if (x.recipient.consentWithdrawn)
    throw new ConflictError('errors.pipeline.message.consentWithdrawn');
  if (!x.destination) throw new ValidationError('errors.pipeline.message.noAddress');
  // A real site with no provider for this channel: say so instead of queueing what cannot be sent.
  if (channelsRefusingFreeText().includes(x.channel))
    throw new ConflictError('errors.pipeline.message.channelNotSetUp');
  if (x.missing.length > 0) throw new ValidationError('errors.pipeline.message.missingField');
  if (x.channel === 'sms' && x.body.length > MESSAGE_LIMITS.sms) {
    throw new ValidationError('errors.pipeline.message.tooLong');
  }
  // Same guard as core's notifications: no identity numbers, bank numbers or one-time codes in a message.
  if (x.subject) assertNoSensitiveText('subject', x.subject);
  assertNoSensitiveText('body', x.body);
  const orgId = s.actor.orgId;
  const [delivery] = await s.tx
    .insert(notificationDeliveries)
    .values({
      orgId,
      // The row belongs to the candidate's account when there is one, else to the sender.
      userId: x.recipient.userId ?? s.actor.userId!,
      eventKey: DELIVERY_EVENT_KEY,
      channel: x.channel,
      destination: x.destination,
      subject: x.subject,
      body: x.body,
      maxAttempts: DELIVERY_MAX_ATTEMPTS,
    })
    .returning({ id: notificationDeliveries.id });
  if (calendar && x.channel === 'email') await addDeliveryCalendar(s, delivery!.id, calendar);
  const [message] = await s.tx
    .insert(candidateMessages)
    .values({
      orgId,
      candidateId: x.recipient.candidateId,
      applicationId: x.recipient.applicationId,
      templateId: x.template.id,
      openingId: x.openingId,
      channel: x.channel,
      purpose: x.template.purpose,
      destinationMasked:
        x.channel === 'email' ? maskEmail(x.destination) : maskPhone(x.destination),
      subject: x.subject,
      body: x.body,
      deliveryId: delivery!.id,
      sentBy: s.actor.userId!,
      // The candidate timeline's clock, so a message sorts after what caused it.
      createdAt: new Date(),
    })
    .returning({ id: candidateMessages.id });
  await s.tx
    .update(candidates)
    .set({ lastActivityAt: sql`now()` })
    .where(eq(candidates.id, x.recipient.candidateId));
  // The audit entry names the template, channel and purpose, never the text or the address.
  await s.audit({
    action: 'recruitment.message.send',
    entityType: 'recruitment.candidate',
    entityId: x.recipient.candidateId,
    after: {
      messageId: message!.id,
      channel: x.channel,
      purpose: x.template.purpose,
      template: x.template.name,
    },
  });
  return { messageId: message!.id, deliveryId: delivery!.id };
}

export const bulkMessageSchema = z.object({
  applicationIds: z.array(z.uuid()).min(1).max(200),
  templateId: z.uuid(),
});

export async function bulkSendMessage(s: ScopedSession, raw: z.input<typeof bulkMessageSchema>) {
  const input = bulkMessageSchema.parse(raw);
  await s.where(applicationsMessageResource, p['recruitment.message.send']);
  return forEachApplication(s, input.applicationIds, (inner, applicationId) =>
    sendMessage(inner, { applicationId, templateId: input.templateId }),
  );
}
