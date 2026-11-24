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
};
