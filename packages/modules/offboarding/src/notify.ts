import { defineNotificationEvent, getFieldCipher, notify, ScopedSession } from '@solarhr/core';

/* What offboarding tells people: a stage and a date, never the grounds of an exit or an amount. */

const inApp = ['in_app'] as const;

export const exitEvents = {
  approved: defineNotificationEvent({
    key: 'offboarding.exit.approved',
    variables: ['lastDay'],
    defaultChannels: [...inApp],
    english: {
      title: 'Your exit is confirmed',
      body: 'Your last working day is {{lastDay}}. Your exit page shows what happens next.',
    },
  }),
  decided: defineNotificationEvent({
    key: 'offboarding.exit.decided',
    variables: ['outcome'],
    defaultChannels: [...inApp],
    english: {
      title: 'Your resignation was {{outcome}}',
      body: 'Open your exit page for the details.',
    },
  }),
  changed: defineNotificationEvent({
    key: 'offboarding.exit.changed',
    variables: ['outcome'],
    defaultChannels: [...inApp],
    english: {
      title: 'The change to your exit was {{outcome}}',
      body: 'Open your exit page for the details.',
    },
  }),
  clearance: defineNotificationEvent({
    key: 'offboarding.clearance.waiting',
    variables: ['personName'],
    defaultChannels: [...inApp],
    english: {
      title: 'Clearance waiting',
      body: 'Items of {{personName}}’s exit wait for your sign-off.',
    },
  }),
  letterToSign: defineNotificationEvent({
    key: 'offboarding.letter.to_sign',
    variables: ['personName'],
    defaultChannels: [...inApp],
    english: {
      title: 'A letter waits for your signature',
      body: 'Sign the exit letter of {{personName}}.',
    },
  }),
  letterReady: defineNotificationEvent({
    key: 'offboarding.letter.ready',
    variables: [],
    defaultChannels: [...inApp],
    english: {
      title: 'Your letter is ready',
      body: 'Download it from your exit page.',
    },
  }),
};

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
    console.warn(`[offboarding] notice not sent: ${(error as Error).name}`);
  }
}
