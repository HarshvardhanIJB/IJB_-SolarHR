import { defineNotificationEvent } from '@solarhr/core';

/*
 * Notification events of the leave module. Bodies never carry personal data beyond what the
 * recipient already knows; the screens show the detail.
 */
export const leaveEvents = {
  decided: defineNotificationEvent({
    key: 'leave.request.decided',
    variables: ['outcome', 'from', 'to'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Your leave was {{outcome}}',
      body: 'Your leave request for {{from}} to {{to}} was {{outcome}}.',
    },
  }),
  compOffExpiring: defineNotificationEvent({
    key: 'leave.comp_off.expiring',
    variables: ['expiresOn', 'days'],
    defaultChannels: ['in_app'],
    english: {
      title: 'A compensatory day off is about to expire',
      body: '{{days}} of your compensatory days off expire on {{expiresOn}}. Apply for them before then.',
    },
  }),
  compOffExpired: defineNotificationEvent({
    key: 'leave.comp_off.expired',
    variables: ['expiresOn', 'days'],
    defaultChannels: ['in_app'],
    english: {
      title: 'A compensatory day off expired',
      body: '{{days}} of your compensatory days off expired on {{expiresOn}}.',
    },
  }),
};
