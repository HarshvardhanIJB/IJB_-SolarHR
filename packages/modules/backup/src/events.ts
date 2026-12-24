import { defineNotificationEvent } from '@solarhr/core';

/** Told to administrators; the words never carry a record, only the facts of the backup. */
export const backupEvents = {
  stale: defineNotificationEvent({
    key: 'backup.health.stale',
    variables: ['hours'],
    defaultChannels: ['in_app', 'email'],
    english: {
      title: 'The site has no recent backup',
      body: 'The newest backup is {{hours}} hours old (or there is none). Open the backup screen to see why.',
    },
  }),
  attention: defineNotificationEvent({
    key: 'backup.health.attention',
    variables: ['problem'],
    defaultChannels: ['in_app', 'email'],
    english: {
      title: 'The backup needs attention',
      body: '{{problem}}',
    },
  }),
  restoreFailed: defineNotificationEvent({
    key: 'backup.restore.failed',
    variables: ['reason'],
    defaultChannels: ['in_app', 'email'],
    english: {
      title: 'The restore test failed',
      body: 'The newest backup could not be restored in the test: {{reason}}',
    },
  }),
};
