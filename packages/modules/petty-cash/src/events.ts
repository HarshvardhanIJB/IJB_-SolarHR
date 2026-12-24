import { defineNotificationEvent } from '@solarhr/core';

/*
 * What a custodian is told (registered as `notifications.<key>.title|body`). No amounts: the float's
 * screen shows them.
 */
export const pettyCashEvents = {
  calledOff: defineNotificationEvent({
    key: 'pettycash.cash.called_off',
    variables: ['float', 'what'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Cash you were expecting was called off',
      body: 'The {{what}} for float {{float}} is no longer expected. If it did arrive, your next count will be over: say so as the reason.',
    },
  }),
};
