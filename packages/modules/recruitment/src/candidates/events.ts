import { defineNotificationEvent } from '@solarhr/core';

/** Raised when someone is @mentioned in a candidate note (REC-07). */
export const candidateEvents = {
  mentioned: defineNotificationEvent({
    key: 'recruitment.candidate.mentioned',
    variables: ['authorName', 'candidateName'],
    defaultChannels: ['in_app'],
    english: {
      title: 'You were mentioned',
      body: '{{authorName}} mentioned you in a note on {{candidateName}}.',
    },
  }),
};
