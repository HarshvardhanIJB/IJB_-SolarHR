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
  ruleClosed: defineNotificationEvent({
    key: 'automation.rule.closed',
    variables: ['ruleName', 'reason'],
    defaultChannels: ['in_app'],
    optionalChannels: ['email'],
    mandatory: ['in_app'],
    english: {
      title: 'Your sent-back rule was closed',
      body: 'An approver closed your sent-back version of “{{ruleName}}”. Their reason: {{reason}}',
    },
  }),
  ruleClosedPlain: defineNotificationEvent({
    key: 'automation.rule.closed_plain',
    variables: ['reason'],
    defaultChannels: ['in_app'],
    optionalChannels: ['email'],
    mandatory: ['in_app'],
    english: {
      title: 'Your sent-back rule was closed',
      body: 'An approver closed your sent-back version of an automation rule. Their reason: {{reason}}',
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
