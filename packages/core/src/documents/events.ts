import { defineNotificationEvent } from '../notifications/events';

/** Notification events raised by the document jobs. */
export const documentEvents = {
  expiring: defineNotificationEvent({
    key: 'documents.document.expiring',
    variables: ['typeName', 'documentTitle', 'expiresOn', 'daysLeft'],
    defaultChannels: ['in_app', 'email'],
    english: {
      title: 'Document expiring soon',
      body: '{{typeName}} "{{documentTitle}}" expires on {{expiresOn}} ({{daysLeft}} days left).',
    },
  }),
  expired: defineNotificationEvent({
    key: 'documents.document.expired',
    variables: ['typeName', 'documentTitle', 'expiresOn'],
    defaultChannels: ['in_app', 'email'],
    english: {
      title: 'Document expired',
      body: '{{typeName}} "{{documentTitle}}" expired on {{expiresOn}}.',
    },
  }),
  retentionDue: defineNotificationEvent({
    key: 'documents.retention.due',
    variables: ['count'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Documents ready for purge',
      body: '{{count}} document(s) are past their retention period and wait for a purge confirmation.',
    },
  }),
};
