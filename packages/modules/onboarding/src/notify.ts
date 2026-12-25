import {
  defineNotificationEvent,
  DomainError,
  getEnv,
  getFieldCipher,
  notify,
  ScopedSession,
} from '@solarhr/core';

/*
 * What the module tells people. Notifications carry names, a document's name and a date, never a
 * reason someone typed and never a number from the person's record. A notification must never fail
 * the change it announces: a refusal part-way rolls back to a savepoint and the caller carries on.
 */

export const onboardingEvents = {
  opened: defineNotificationEvent({
    key: 'onboarding.case.opened',
    variables: ['companyName'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Your joining formalities are ready',
      body: '{{companyName}} needs a few details and documents before you join. Open the portal to start; you can save and come back at any time.',
    },
  }),
  returned: defineNotificationEvent({
    key: 'onboarding.item.returned',
    variables: ['companyName'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Something needs another look',
      body: '{{companyName}} has sent something back with a note. Open your joining formalities, fix only that part and send it again.',
    },
  }),
  reopened: defineNotificationEvent({
    key: 'onboarding.case.reopened',
    variables: ['companyName'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Your joining formalities were reopened',
      body: '{{companyName}} reopened part of your joining formalities and left a note. Open them to see what to change.',
    },
  }),
  submitted: defineNotificationEvent({
    key: 'onboarding.case.submitted',
    variables: ['candidateName'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Onboarding is ready to check',
      body: '{{candidateName}} has finished their joining formalities. The items are waiting for verification.',
    },
  }),
  verified: defineNotificationEvent({
    key: 'onboarding.case.verified',
    variables: ['candidateName'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Onboarding is verified',
      body: 'Every item of {{candidateName}} is accepted. Joining can go ahead.',
    },
  }),
  kitPart: defineNotificationEvent({
    key: 'onboarding.kit.part_waiting',
    variables: ['candidateName'],
    defaultChannels: ['in_app'],
    english: {
      title: 'A joining form waits for your signature',
      body: 'A form of {{candidateName}} asks for your part. Open your forms to sign to fill and sign it.',
    },
  }),
  followCandidate: defineNotificationEvent({
    key: 'onboarding.follow.candidate',
    variables: ['documentName', 'dueDate', 'companyName'],
    defaultChannels: ['in_app'],
    english: {
      title: 'A document is due soon',
      body: '{{companyName}} is waiting for your {{documentName}}, due on {{dueDate}}. Please upload it in your joining formalities.',
    },
  }),
  followHr: defineNotificationEvent({
    key: 'onboarding.follow.hr',
    variables: ['candidateName', 'documentName', 'dueDate'],
    defaultChannels: ['in_app'],
    english: {
      title: 'A promised document is due soon',
      body: '{{candidateName}} promised {{documentName}} by {{dueDate}}. It is not in yet.',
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
  }
}

export const caseLinkForCandidate = () => '/candidate/onboarding';
export const kitPartsLink = () => '/staff/joining-forms';
export const caseLinkForStaff = (caseId: string) => `/staff/hiring/onboarding/${caseId}`;
export const absoluteCandidateLink = () =>
  `${getEnv().APP_URL.replace(/\/$/, '')}/candidate/onboarding`;
