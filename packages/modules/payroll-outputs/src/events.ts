import { defineNotificationEvent } from '@solarhr/core';
import { EVENTS } from './constants';

/*
 * What the module tells people. A notice carries the month only, never an amount; it opens the
 * employee's payslip list.
 */
export const outputEvents = {
  slipReady: defineNotificationEvent({
    key: EVENTS.slipReady,
    variables: ['month'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Your payslip is ready',
      // The guard reads "payslip" next to digits as a salary figure: the month comes first, the page name last.
      body: 'Your slip for {{month}} is ready to open on your Payslips page.',
    },
  }),
  // WP-39: a payment after the person left is a payment advice, never called a payslip.
  adviceReady: defineNotificationEvent({
    key: EVENTS.adviceReady,
    variables: ['month'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Your payment advice is ready',
      body: 'Your payment advice for {{month}} is ready to open on your Payslips page.',
    },
  }),
  // Sent to the person's own email after they left: no figure, no attachment, and always sent.
  heldReady: defineNotificationEvent({
    key: EVENTS.heldReady,
    variables: ['until'],
    defaultChannels: ['in_app', 'email'],
    mandatory: true,
    english: {
      title: 'A payslip is waiting for you',
      body: 'Pay that was held has been released. Sign in by {{until}} to read and download its payslip. Your sign-in closes again after that day.',
    },
  }),
};
