import { defineNotificationEvent } from '@solarhr/core';

/** Notification events raised when an application arrives (REC-03). */
export const recruitmentEvents = {
  received: defineNotificationEvent({
    key: 'recruitment.application.received',
    variables: ['openingTitle', 'applicationNumber'],
    defaultChannels: ['in_app'],
    english: {
      title: 'New application',
      body: 'Application {{applicationNumber}} arrived for {{openingTitle}}.',
    },
  }),
  acknowledged: defineNotificationEvent({
    key: 'recruitment.application.acknowledged',
    variables: ['openingTitle', 'applicationNumber'],
    defaultChannels: ['in_app', 'sms'],
    english: {
      title: 'We have your application',
      body: 'Thank you. We received your application {{applicationNumber}} for {{openingTitle}} and will be in touch.',
    },
  }),
};
