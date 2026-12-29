import { definePermissions } from '@solarhr/core';

/*
 * Permission catalogue of automation (CORE-13). Seeded onto the starter roles by `reference.ts`.
 * A task needs no permission: it is read and closed by the person it names.
 */
export const automationPermissions = definePermissions({
  'automation.rule.read': 'See automation rules and what they did',
  'automation.rule.manage': 'Create, change and switch on or off automation rules',
  'automation.rule.approve':
    'Approve a rule made by someone else that changes a field or calls a webhook',
  'automation.webhook.manage': 'Add webhook addresses and use them in rules',
});

export const ROLE_GRANTS: Readonly<Record<string, readonly string[]>> = {
  admin: [
    'automation.rule.read',
    'automation.rule.manage',
    'automation.rule.approve',
    'automation.webhook.manage',
  ],
  hr_admin: ['automation.rule.read', 'automation.rule.manage', 'automation.rule.approve'],
};

export const AUDIT = {
  rule: 'automation.rule',
  version: 'automation.rule_version',
  run: 'automation.run',
  task: 'automation.task',
  endpoint: 'automation.webhook_endpoint',
  delivery: 'automation.webhook_delivery',
} as const;

export const APPROVAL_ENTITY = 'automation.rule_version';
export const APPROVER_RESOLVER = 'automation_approvers';
export const SECRET_PURPOSE = 'automation_webhook_endpoints.secret';
