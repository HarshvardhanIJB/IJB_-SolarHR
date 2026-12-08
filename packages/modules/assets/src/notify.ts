import { defineNotificationEvent, getFieldCipher, notify, ScopedSession } from '@solarhr/core';

/*
 * What the module tells people: names of things and dates, never an amount or a typed reason.
 * A notification never fails the change it announces.
 */

const inApp = ['in_app'] as const;

export const assetEvents = {
  handover: defineNotificationEvent({
    key: 'assets.handover.issued',
    variables: ['count'],
    defaultChannels: [...inApp],
    english: {
      title: 'Please confirm what you received',
      body: '{{count}} item(s) are recorded as given to you. Open “My assets” to check and sign.',
    },
  }),
  report: defineNotificationEvent({
    key: 'assets.report.made',
    variables: ['personName', 'itemName'],
    defaultChannels: [...inApp],
    english: {
      title: 'A loss or damage report',
      body: '{{personName}} reported a problem with {{itemName}}.',
    },
  }),
  warranty: defineNotificationEvent({
    key: 'assets.warranty.ending',
    variables: ['itemName', 'dueDate'],
    defaultChannels: [...inApp],
    english: {
      title: 'Warranty ending',
      body: 'The warranty of {{itemName}} ends on {{dueDate}}.',
    },
  }),
  clearanceReturned: defineNotificationEvent({
    key: 'assets.clearance.returned',
    variables: ['personName'],
    defaultChannels: [...inApp],
    english: {
      title: 'An asset clearance came back to you',
      body: 'What {{personName}} holds changed after you sent it. Check the lines and send it again.',
    },
  }),
  replacement: defineNotificationEvent({
    key: 'assets.replacement.due',
    variables: ['itemName', 'personName', 'dueDate'],
    defaultChannels: [...inApp],
    english: {
      title: 'Replacement due',
      body: '{{itemName}} given to {{personName}} is due for replacement on {{dueDate}}.',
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
    console.warn(`[assets] notice not sent: ${(error as Error).name}`);
  }
}
