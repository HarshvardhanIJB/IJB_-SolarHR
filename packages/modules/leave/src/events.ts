import { defineNotificationEvent } from '@solarhr/core';

/*
 * Notification events of the leave module. Bodies never carry personal data beyond what the
 * recipient already knows; the screens show the detail.
 */
export const leaveEvents = {
  compOffOverdue: defineNotificationEvent({
    key: 'leave.comp_off.overdue',
    variables: ['count', 'detail'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Compensatory days are overdue',
      body: '{{count}} weekly-off or holiday claims are past the date their compensatory day should have been credited: {{detail}}.',
    },
  }),
  decided: defineNotificationEvent({
    key: 'leave.request.decided',
    variables: ['outcome', 'from', 'to'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Your leave was {{outcome}}',
      body: 'Your leave request for {{from}} to {{to}} was {{outcome}}.',
    },
  }),
  withdrawnByPerson: defineNotificationEvent({
    key: 'leave.request.withdrawn_by_person',
    variables: ['name', 'from', 'to'],
    defaultChannels: ['in_app'],
    english: {
      title: '{{name}} withdrew leave filed for them',
      body: '{{name}} withdrew the leave HR had filed for them, {{from}} to {{to}}.',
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
  yearEndReady: defineNotificationEvent({
    key: 'leave.year_end.ready',
    variables: ['year'],
    defaultChannels: ['in_app'],
    english: {
      title: 'The leave year end is ready to review',
      body: 'A proposal for the leave year that ended on {{year}} is waiting. Balances change only when a second person approves it.',
    },
  }),
  absentWithoutLeave: defineNotificationEvent({
    key: 'leave.absence.unapproved',
    variables: ['name', 'from', 'to', 'days'],
    defaultChannels: ['in_app'],
    english: {
      title: '{{name}} is absent without leave',
      body: '{{name}} has been absent without leave for {{days}} working days, from {{from}} to {{to}}.',
    },
  }),
  rotationExpiring: defineNotificationEvent({
    key: 'leave.rotation.expiring',
    variables: ['expiresOn', 'days'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Site rotation leave is about to lapse',
      body: '{{days}} days of your site rotation leave lapse on {{expiresOn}}. Agree the dates with your manager before then.',
    },
  }),
  rotationExpired: defineNotificationEvent({
    key: 'leave.rotation.expired',
    variables: ['expiresOn', 'days'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Site rotation leave lapsed',
      body: '{{days}} days of your site rotation leave lapsed on {{expiresOn}}.',
    },
  }),
};
