import { definePermissions } from '../access/permissions';
import { defineNotificationEvent } from '../notifications/events';

export const esignPermissions = definePermissions({
  'esign.request.create': 'Send documents out for signature',
  'esign.request.read': 'View signing requests of the organisation',
  'esign.request.manage': 'Cancel signing requests of other people',
});

export const esignEvents = {
  pending: defineNotificationEvent({
    key: 'esign.request.pending',
    variables: ['documentTitle', 'roleLabel'],
    defaultChannels: ['in_app', 'email'],
    english: {
      title: 'Document waiting for your signature',
      body: '"{{documentTitle}}" is waiting for your signature as {{roleLabel}}.',
    },
  }),
  completed: defineNotificationEvent({
    key: 'esign.request.completed',
    variables: ['documentTitle', 'reference'],
    defaultChannels: ['in_app', 'email'],
    english: {
      title: 'Document fully signed',
      body: '"{{documentTitle}}" has been signed by everyone (reference {{reference}}).',
    },
  }),
  declined: defineNotificationEvent({
    key: 'esign.request.declined',
    variables: ['documentTitle', 'roleLabel'],
    defaultChannels: ['in_app', 'email'],
    english: {
      title: 'Signature declined',
      body: 'The {{roleLabel}} declined to sign "{{documentTitle}}".',
    },
  }),
  expired: defineNotificationEvent({
    key: 'esign.request.expired',
    variables: ['documentTitle'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Signing request expired',
      body: 'The signing request for "{{documentTitle}}" expired before everyone signed.',
    },
  }),
};

export const DEFAULT_CONSENT_TEXT =
  "I have read this document and I agree to sign it electronically. I understand that my name or drawn signature, the time, my IP address and the document's checksum are recorded as my signature on this document.";
