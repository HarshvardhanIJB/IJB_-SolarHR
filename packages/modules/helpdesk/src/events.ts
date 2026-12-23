import { defineNotificationEvent } from '@solarhr/core';
import { CONFIDENTIAL_NOTICE, EVENTS } from './constants';

/*
 * Notification events. A help case names its reference (letters only) and nothing it says. A
 * confidential matter has exactly one fixed text with no variable at all: the notification never
 * says which matter, who, what kind or what stage.
 */
export const helpdeskEvents = {
  caseUpdate: defineNotificationEvent({
    key: EVENTS.caseUpdate,
    variables: ['reference'],
    defaultChannels: ['in_app'],
    optionalChannels: ['email'],
    english: {
      title: 'Your help case has an update',
      body: 'Case {{reference}} has a new reply or a new status.',
    },
  }),
  confidential: defineNotificationEvent({
    key: EVENTS.confidential,
    variables: [],
    defaultChannels: ['in_app', 'email'],
    mandatory: ['in_app'],
    english: { title: CONFIDENTIAL_NOTICE.title, body: CONFIDENTIAL_NOTICE.body },
  }),
};
