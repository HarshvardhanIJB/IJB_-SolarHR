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
