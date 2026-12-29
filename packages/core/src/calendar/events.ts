import { defineNotificationEvent } from '../notifications/events';

/* What people are told about writing to Microsoft 365 calendars. */

export const calendarFirstWrite = defineNotificationEvent({
  key: 'core.calendar.first_write',
  variables: [],
  defaultChannels: ['in_app'],
  mandatory: true,
  english: {
    title: 'Your work calendar now shows your leave, interviews and training',
    body: 'SolarHR writes them into your Microsoft 365 calendar. Colleagues who look at your free time see approved leave as out of office. You can turn this off on your Security page.',
  },
});

export const calendarSyncPaused = defineNotificationEvent({
  key: 'core.calendar.sync_paused',
  variables: [],
  defaultChannels: ['in_app'],
  mandatory: true,
  english: {
    title: 'Writing to staff calendars is paused',
    body: 'Open Staff calendars under company settings to see why, then check the connection.',
  },
});
