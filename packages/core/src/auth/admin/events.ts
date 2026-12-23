import { defineNotificationEvent } from '../../notifications/events';

/*
 * What a person is told when someone else changes their access. Always in the app; by e-mail and SMS
 * too when a provider is set up, at the contact they had BEFORE the change (the outbox row is written
 * first). Variables never carry the new number or address.
 */
const variables = ['actorName', 'change'] as const;

export const accessEvents = {
  changed: defineNotificationEvent({
    key: 'core.access.changed',
    variables,
    defaultChannels: ['in_app', 'email', 'sms'],
    mandatory: true,
    english: {
      title: 'Your sign-in was changed',
      body: '{{actorName}} changed your sign-in: {{change}}. If you did not expect this, tell an administrator straight away.',
    },
  }),
  proposed: defineNotificationEvent({
    key: 'core.access.proposed',
    variables,
    defaultChannels: ['in_app', 'email'],
    mandatory: ['in_app'],
    english: {
      title: 'A change to your access was proposed',
      body: '{{actorName}} proposed a change to your access: {{change}}. It takes effect only when someone else approves it.',
    },
  }),
};

/** The words for each kind of change in a notification (no numbers, addresses or names). */
export const changeWords: Record<string, string> = {
  login_created: 'a login was created for you',
  invitation_created: 'a new invitation to set your password was made',
  role_grant: 'a role was given to you',
  role_remove: 'a role was taken away',
  first_appointment: 'you were made an administrator',
  disable: 'your login was disabled',
  enable: 'your login was enabled again',
  end_sessions: 'you were signed out everywhere',
  reset_two_factor: 'your second factor was reset; you will set it up again at your next sign-in',
  change_phone: 'your phone number was changed',
  change_email: 'your e-mail address was changed',
  recover: 'your password was cleared so that you can set a new one with an invitation',
};
