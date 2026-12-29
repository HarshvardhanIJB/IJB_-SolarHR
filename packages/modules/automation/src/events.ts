import { defineNotificationEvent } from '@solarhr/core';

/*
 * The notifications automation sends. A rule's alert is the rule author's own words, checked for
 * sensitive values when saved and again when sent; it reaches only someone who could see for
 * themselves what it is about (reach.ts).
 */
export const automationEvents = {
  alert: defineNotificationEvent({
    key: 'automation.rule.alert',
    variables: ['title', 'message'],
    defaultChannels: ['in_app'],
    optionalChannels: ['email'],
    english: { title: '{{title}}', body: '{{message}}' },
  }),
  webhookFailed: defineNotificationEvent({
    key: 'automation.webhook.failed',
    variables: ['ruleName', 'endpointName'],
    defaultChannels: ['in_app'],
    optionalChannels: ['email'],
    mandatory: ['in_app'],
    english: {
      title: 'A webhook message was not delivered',
      body: 'The rule “{{ruleName}}” could not reach {{endpointName}} and has stopped trying. Open the rule to see why.',
    },
  }),
  // The same news when the names themselves would be refused by the guard.
  webhookFailedPlain: defineNotificationEvent({
    key: 'automation.webhook.failed_plain',
    variables: [],
    defaultChannels: ['in_app'],
    optionalChannels: ['email'],
    mandatory: ['in_app'],
    english: {
      title: 'A webhook message was not delivered',
      body: 'A message of an automation rule could not be delivered. Open the rule to see why.',
    },
  }),
  taskAssigned: defineNotificationEvent({
    key: 'automation.task.assigned',
    variables: ['title', 'dueDate'],
    defaultChannels: ['in_app'],
    optionalChannels: ['email'],
    english: {
      title: 'A task is yours',
      body: '“{{title}}” is due on {{dueDate}}. Open “My tasks” to see it.',
    },
  }),
};
