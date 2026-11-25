import { defineNotificationEvent } from '@solarhr/core';

/*
 * Notification events of the expenses module. Bodies carry the claim's reference and the stage only:
 * never an amount or anything about the person. The screens show the detail.
 */
export const expenseEvents = {
  moved: defineNotificationEvent({
    key: 'expenses.claim.moved',
    variables: ['serial', 'stage'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Your expense claim {{stage}}',
      body: 'Your expense claim {{serial}} {{stage}}. Open it to see the trail.',
    },
  }),
  raised: defineNotificationEvent({
    key: 'expenses.claim.raised',
    variables: ['serial'],
    defaultChannels: ['in_app'],
    english: {
      title: 'An expense claim was raised for you',
      body: 'An expense claim {{serial}} was raised on your behalf. Open it to see what was claimed.',
    },
  }),
};
