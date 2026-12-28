import { defineNotificationEvent } from '@solarhr/core';

/*
 * What a scheduled report tells its owner (WP-61a). Delivery is in the app today; an e-mail gateway
 * only has to switch the channel on, the words and the link are here. No figure from a report ever
 * goes into a message: the file is fetched in the app, under a check of the reader's rights.
 */

export const reportReady = defineNotificationEvent({
  key: 'reports.delivery.ready',
  variables: ['reportName', 'detail'],
  defaultChannels: ['in_app'],
  optionalChannels: ['email'],
  english: { title: '{{reportName}} is ready', body: '{{detail}}' },
});

export const reportNotDelivered = defineNotificationEvent({
  key: 'reports.delivery.failed',
  variables: ['reportName', 'reason'],
  defaultChannels: ['in_app'],
  optionalChannels: ['email'],
  english: { title: '{{reportName}} was not delivered', body: '{{reason}}' },
});

/** To an administrator, when the owner of a schedule can no longer be told. */
export const reportOwnerGone = defineNotificationEvent({
  key: 'reports.delivery.orphaned',
  variables: ['reportName', 'ownerName'],
  defaultChannels: ['in_app'],
  optionalChannels: ['email'],
  english: {
    title: 'A scheduled report has stopped',
    body: '{{ownerName}} can no longer sign in or has left, so {{reportName}} is no longer sent. Its schedule is paused.',
  },
});
