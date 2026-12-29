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
  deviceReadsConfirmed: defineNotificationEvent({
    key: 'attendance.device.reads_confirmed',
    variables: ['device', 'imported', 'waiting', 'failed'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Device reads were confirmed',
      body: '{{device}}: {{imported}} imported, {{waiting}} left waiting, {{failed}} not worked out or claimed. Open the device to see them.',
    },
  }),
};
