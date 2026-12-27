import { and, eq } from '@solarhr/db/orm';
import { messageTemplates } from '@solarhr/db';
import {
  defineNotificationEvent,
  DomainError,
  getEnv,
  getFieldCipher,
  notify,
  ScopedSession,
} from '@solarhr/core';
import { sendMessage, type MergeValues } from '@solarhr/module-recruitment';

/*
 * What the module tells people. Notifications carry names and the opening title, never an amount.
 * A notification or a message must never fail the change it announces: a refusal part-way rolls back
 * to a savepoint and the caller learns what happened.
 */

export const offerEvents = {
  approved: defineNotificationEvent({
    key: 'offers.offer.approved',
    variables: ['candidateName', 'openingTitle'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Offer approved',
      body: 'The offer for {{candidateName}} ({{openingTitle}}) is approved. The letter is being prepared.',
    },
  }),
  returned: defineNotificationEvent({
    key: 'offers.offer.returned',
    variables: ['candidateName', 'openingTitle', 'outcome'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Offer needs changes',
      body: 'The offer for {{candidateName}} ({{openingTitle}}) was {{outcome}}.',
    },
  }),
  letterReady: defineNotificationEvent({
    key: 'offers.offer.letter_ready',
    variables: ['candidateName', 'openingTitle'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Offer letter ready',
      body: 'The letter for {{candidateName}} ({{openingTitle}}) is ready to send.',
    },
  }),
  sent: defineNotificationEvent({
    key: 'offers.offer.sent',
    variables: ['companyName', 'openingTitle'],
    defaultChannels: ['in_app'],
    english: {
      title: 'You have an offer',
      body: '{{companyName}} has sent you an offer for {{openingTitle}}. Open it to read and reply.',
    },
  }),
  reminder: defineNotificationEvent({
    key: 'offers.offer.reminder',
    variables: ['companyName', 'openingTitle'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Your offer is waiting',
      body: 'Your offer from {{companyName}} for {{openingTitle}} is still open. Please reply before it closes.',
    },
  }),
  responded: defineNotificationEvent({
    key: 'offers.offer.responded',
    variables: ['candidateName', 'openingTitle', 'answer'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Candidate replied to the offer',
      body: '{{candidateName}} ({{openingTitle}}): {{answer}}.',
    },
  }),
  extended: defineNotificationEvent({
    key: 'offers.offer.extended',
    variables: ['companyName', 'openingTitle', 'validUntil'],
    defaultChannels: ['in_app'],
    english: {
      title: 'New date for your offer',
      body: 'Your offer from {{companyName}} for {{openingTitle}} is now open until {{validUntil}}. The letter was issued again with that date and the earlier signing link is replaced.',
    },
  }),
  extensionDecided: defineNotificationEvent({
    key: 'offers.offer.extension_decided',
    variables: ['candidateName', 'openingTitle', 'outcome'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Longer validity decided',
      body: 'The longer validity asked for {{candidateName}} ({{openingTitle}}) was {{outcome}}.',
    },
  }),
  expired: defineNotificationEvent({
    key: 'offers.offer.expired',
    variables: ['candidateName', 'openingTitle'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Offer expired',
      body: 'The offer for {{candidateName}} ({{openingTitle}}) passed its validity date without a reply.',
    },
  }),
  withdrawn: defineNotificationEvent({
    key: 'offers.offer.withdrawn',
    variables: ['companyName', 'openingTitle'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Offer withdrawn',
      body: '{{companyName}} has withdrawn the offer for {{openingTitle}}.',
    },
  }),
  withdrawalDecided: defineNotificationEvent({
    key: 'offers.offer.withdrawal_decided',
    variables: ['candidateName', 'openingTitle', 'outcome'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Withdrawal decided',
      body: 'The withdrawal of the accepted offer for {{candidateName}} ({{openingTitle}}) was {{outcome}}.',
    },
  }),
};

/** Tells people in the app, never failing the change it announces; nobody is told about their own action. */
export async function notifyQuietly(
  s: ScopedSession,
  event: Parameters<typeof notify>[1]['event'],
  recipients: readonly (string | null | undefined)[],
  vars: Record<string, string>,
  path: string,
): Promise<void> {
  const to = [...new Set(recipients.filter((id): id is string => Boolean(id)))].filter(
    (id) => id !== s.actor.userId,
  );
  if (to.length === 0) return;
  try {
    await s.tx.transaction((inner) =>
      notify(new ScopedSession(inner, s.actor, getFieldCipher()), {
        event,
        recipients: to,
        vars,
        link: { path },
      }),
    );
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    const key = typeof event === 'string' ? event : event.key;
    console.warn(`[offers] notice ${key} not sent: ${error.code}`);
  }
}

export type CandidateNotice = 'sent' | 'no_template' | 'no_address' | 'refused';

/** What happened to a message to the candidate, and for a refusal the error's code (never the text). */
export interface CandidateMessage {
  notice: CandidateNotice;
  reason: string | null;
}

/**
 * Tells the candidate through WP-14's message service, from the organisation's templates
 * (`<key>` for e-mail, `<key>_sms` for a text). The result says what happened so the screen can tell HR.
 */
export async function messageCandidateWithReason(
  s: ScopedSession,
  application: { id: string; email: string | null; phone: string | null },
  templateKey: string,
  extra: MergeValues,
): Promise<CandidateMessage> {
  const key = application.email ? templateKey : `${templateKey}_sms`;
  if (!application.email && !application.phone) return { notice: 'no_address', reason: null };
  const [template] = await s.tx
    .select({ id: messageTemplates.id })
    .from(messageTemplates)
    .where(
      and(
        eq(messageTemplates.orgId, s.actor.orgId),
        eq(messageTemplates.key, key),
        eq(messageTemplates.active, true),
      ),
    );
  if (!template) return { notice: 'no_template', reason: null };
  try {
    await s.tx.transaction((inner) =>
      sendMessage(
        new ScopedSession(inner, s.actor, getFieldCipher()),
        { applicationId: application.id, templateId: template.id },
        extra,
      ),
    );
    return { notice: 'sent', reason: null };
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    // The reason is kept (the error's code, never the text) so HR can be told why.
    return { notice: 'refused', reason: error.code };
  }
}

/** The same, when only what happened matters. */
export async function messageCandidate(
  s: ScopedSession,
  application: { id: string; email: string | null; phone: string | null },
  templateKey: string,
  extra: MergeValues,
): Promise<CandidateNotice> {
  return (await messageCandidateWithReason(s, application, templateKey, extra)).notice;
}

/** The link a candidate opens: always their own offer page, never a shared secret. */
export const offerLink = (offerId: string): string =>
  `${getEnv().APP_URL.replace(/\/$/, '')}/candidate/offers/${offerId}`;
