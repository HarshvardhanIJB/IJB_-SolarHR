import { defineNotificationEvent } from '../notifications/events';

/** Notification events raised by the approval engine. Variables never carry amounts. */
const variables = ['title', 'stepName', 'actorName'] as const;
const external = { optionalChannels: ['sms', 'whatsapp'] as const };

export const approvalEvents = {
  assigned: defineNotificationEvent({
    key: 'approvals.request.assigned',
    variables,
    defaultChannels: ['in_app', 'email'],
    ...external,
    english: {
      title: 'Approval needed: {{title}}',
      body: '{{title}} is waiting for your approval ({{stepName}}).',
    },
  }),
  reminder: defineNotificationEvent({
    key: 'approvals.request.reminder',
    variables,
    defaultChannels: ['in_app', 'email'],
    ...external,
    english: {
      title: 'Reminder: {{title}}',
      body: '{{title}} is still waiting for your approval ({{stepName}}).',
    },
  }),
  escalated: defineNotificationEvent({
    key: 'approvals.request.escalated',
    variables,
    defaultChannels: ['in_app', 'email'],
    ...external,
    mandatory: ['in_app'],
    english: {
      title: 'Escalated to you: {{title}}',
      body: '{{title}} passed its approval deadline at {{stepName}} and needs your decision.',
    },
  }),
  approved: defineNotificationEvent({
    key: 'approvals.request.approved',
    variables,
    defaultChannels: ['in_app', 'email'],
    ...external,
    english: { title: 'Approved: {{title}}', body: '{{title}} has been approved.' },
  }),
  rejected: defineNotificationEvent({
    key: 'approvals.request.rejected',
    variables,
    defaultChannels: ['in_app', 'email'],
    ...external,
    english: { title: 'Rejected: {{title}}', body: '{{actorName}} rejected {{title}}.' },
  }),
  /**
   * A step that only people ruled out by a separate-user rule could take (the maker, the
   * submitter, the subject, an earlier approver): the maker has to act (take it back).
   */
  noOtherApprover: defineNotificationEvent({
    key: 'approvals.request.no_other_approver',
    variables,
    defaultChannels: ['in_app', 'email'],
    mandatory: ['in_app'],
    english: {
      title: 'No one else can approve: {{title}}',
      body: 'Everyone who could approve {{title}} made it, is the person it is about or has already approved it, and nobody else can take that step. Take it back, or ask an administrator to add an approver.',
    },
  }),
  sentBack: defineNotificationEvent({
    key: 'approvals.request.sent_back',
    variables,
    defaultChannels: ['in_app', 'email'],
    ...external,
    english: {
      title: 'Changes requested: {{title}}',
      body: '{{actorName}} sent {{title}} back for changes.',
    },
  }),
};
