import { defineNotificationEvent } from '@solarhr/core';

/*
 * Notification events of the attendance module. Bodies never carry personal data beyond what the
 * recipient already knows; the screens show the detail.
 */
export const attendanceEvents = {
  dutyProposed: defineNotificationEvent({
    key: 'attendance.duty.proposed',
    variables: ['date'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Your manager asked you to do extra work',
      body: 'You were asked to work extra on {{date}}. It counts only if you accept; you may refuse.',
    },
  }),
  dutyAnswered: defineNotificationEvent({
    key: 'attendance.duty.answered',
    variables: ['date', 'answer'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Your extra-work proposal was answered',
      body: 'The extra work you proposed for {{date}} was {{answer}}.',
    },
  }),
  dutyClosed: defineNotificationEvent({
    key: 'attendance.duty.closed',
    variables: ['date', 'reason'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Your extra-work request was closed',
      body: 'HR closed your request for {{date}}, which had been sent back: {{reason}}',
    },
  }),
};
