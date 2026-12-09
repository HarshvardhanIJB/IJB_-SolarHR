import { defineNotificationEvent, getFieldCipher, notify, ScopedSession } from '@solarhr/core';

/* What the module tells people: a kind and a date, never a reason or an amount. */

const inApp = ['in_app'] as const;

export const movementEvents = {
  applied: defineNotificationEvent({
    key: 'movements.move.applied',
    variables: ['kindName', 'effectiveDate'],
    defaultChannels: [...inApp],
    english: {
      title: 'Your {{kindName}} has taken effect',
      body: 'Your {{kindName}} took effect on {{effectiveDate}}. Your letter will follow.',
    },
  }),
  letter: defineNotificationEvent({
    key: 'movements.letter.ready',
    variables: ['kindName'],
    defaultChannels: [...inApp],
    english: {
      title: 'Your {{kindName}} letter is ready',
      body: 'Open it, read it and sign to acknowledge it.',
    },
  }),
  failed: defineNotificationEvent({
    key: 'movements.move.failed',
    variables: ['personName', 'effectiveDate'],
    defaultChannels: [...inApp],
    english: {
      title: 'A move could not be applied',
      body: 'The move of {{personName}} due on {{effectiveDate}} could not be applied. Open it to see why.',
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
    console.warn(`[movements] notice not sent: ${(error as Error).name}`);
  }
}
