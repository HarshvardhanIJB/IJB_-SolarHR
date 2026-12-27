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
  closed: defineNotificationEvent({
    key: 'offboarding.exit.closed',
    variables: ['reason'],
    defaultChannels: [...inApp],
    english: {
      title: 'HR closed your resignation',
      body: 'Reason: {{reason}}',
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

/* Absence cases: that something waits for the person or for HR, never what a case says. */
export const absenceNotify = {
  sent: defineNotificationEvent({
    key: 'offboarding.absence.notice_sent',
    variables: [],
    defaultChannels: [...inApp],
    english: {
      title: 'The company has sent you a notice',
      body: 'Open your exit page to read it and reply.',
    },
  }),
  byEmail: defineNotificationEvent({
    key: 'offboarding.absence.notice_email',
    variables: [],
    defaultChannels: ['in_app', 'email'],
    english: {
      title: 'A notice from the company is waiting',
      body: 'Sign in and open your exit page to read it and reply.',
    },
  }),
  replied: defineNotificationEvent({
    key: 'offboarding.absence.replied',
    variables: [],
    defaultChannels: [...inApp],
    english: {
      title: 'A reply to an absence notice arrived',
      body: 'Open the case to read it.',
    },
  }),
};

export async function notifyQuietly(
  s: ScopedSession,
  event: Parameters<typeof notify>[1]['event'],
  recipients: readonly (string | null | undefined)[],
  vars: Record<string, string>,
  path: string,
  /** An e-mail address to queue to instead of the recipient's sign-in address. */
  emailTo?: ReadonlyMap<string, string>,
): Promise<{ inApp: number; queued: number } | null> {
  const to = [...new Set(recipients.filter((id): id is string => Boolean(id)))].filter(
    (id) => id !== s.actor.userId,
  );
  if (to.length === 0) return { inApp: 0, queued: 0 };
  try {
    return await s.tx.transaction((inner) =>
      notify(new ScopedSession(inner, s.actor, getFieldCipher()), {
        event,
        recipients: to,
        vars,
        link: { path },
        ...(emailTo ? { emailTo } : {}),
      }),
    );
  } catch (error) {
    console.warn(`[offboarding] notice not sent: ${(error as Error).name}`);
    return null;
  }
}
