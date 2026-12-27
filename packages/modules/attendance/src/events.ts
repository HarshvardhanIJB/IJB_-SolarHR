import { defineNotificationEvent } from '@solarhr/core';

/*
 * Notification events of the attendance module. Bodies never carry personal data beyond what the
 * recipient already knows; the screens show the detail.
 */
export const attendanceEvents = {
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
