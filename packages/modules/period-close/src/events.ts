import { defineNotificationEvent } from '@solarhr/core';

/*
 * Notification events of verification and period close. Bodies never carry attendance details or
 * the text of a note: the screens show the detail.
 */
export const periodCloseEvents = {
  sentBack: defineNotificationEvent({
    key: 'period_close.attendance.sent_back',
    variables: ['managerName', 'periodLabel'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Please check your attendance',
      body: '{{managerName}} asked you to check your attendance for {{periodLabel}} before it is confirmed.',
    },
  }),
  reminder: defineNotificationEvent({
    key: 'period_close.signoff.reminder',
    variables: ['periodLabel', 'dueDate', 'people'],
    defaultChannels: ['in_app', 'email'],
    english: {
      title: 'Confirm your team’s attendance',
      body: 'Attendance for {{periodLabel}} is waiting for your confirmation ({{people}} people to confirm). It is due on {{dueDate}}.',
    },
  }),
  stale: defineNotificationEvent({
    key: 'period_close.signoff.stale',
    variables: ['periodLabel', 'people'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Attendance changed after you confirmed it',
      body: 'Attendance of {{people}} people changed after you confirmed {{periodLabel}}. Please confirm them again.',
    },
  }),
};
