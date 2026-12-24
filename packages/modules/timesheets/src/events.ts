import { defineNotificationEvent } from '@solarhr/core';

/* Reminders of the worker job. They name the week only: nothing about the person or their hours. */
export const timesheetEvents = {
  missing: defineNotificationEvent({
    key: 'timesheets.week.missing',
    variables: ['weekLabel'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Your timesheet is not submitted',
      body: 'Your timesheet for the week of {{weekLabel}} has not been submitted.',
    },
  }),
  waiting: defineNotificationEvent({
    key: 'timesheets.week.waiting',
    variables: ['weekLabel'],
    defaultChannels: ['in_app'],
    english: {
      title: 'A timesheet is waiting for you',
      body: 'A timesheet for the week of {{weekLabel}} is waiting for your decision.',
    },
  }),
};
