import { documentTemplates } from '@solarhr/db';
import { definePermissions } from '../access/permissions';
import { defineResource } from '../access/scope';

export const templatePermissions = definePermissions({
  'templates.template.read': 'View letter, email and form templates',
  'templates.template.manage': 'Create templates and edit drafts; submit versions for publishing',
  'templates.document.generate': 'Generate documents from published templates',
  'templates.field.reveal': 'Print sensitive merge fields unmasked',
});

const p = templatePermissions;

export const templatesResource = defineResource({
  type: 'templates.template',
  table: documentTemplates,
  permissions: {
    read: p['templates.template.read'],
    create: p['templates.template.manage'],
    update: p['templates.template.manage'],
    delete: p['templates.template.manage'],
  },
  scope: {},
  orgWideRead: true,
});
