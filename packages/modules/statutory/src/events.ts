import { defineNotificationEvent } from '@solarhr/core';
import { EVENTS } from './constants';

/*
 * What the module tells people. A reminder names the obligation and its due date, never an amount or
 * a person; it opens the filing page.
 */
export const statutoryEvents = {
  reminder: defineNotificationEvent({
    key: EVENTS.reminder,
    variables: ['what', 'due', 'when'],
    defaultChannels: ['in_app'],
    english: {
      title: 'A statutory filing needs attention',
      body: '{{what}} is due on {{due}} ({{when}}).',
    },
  }),
};
