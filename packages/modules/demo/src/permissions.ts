import { definePermissions } from '@solarhr/core';

/**
 * Permissions of the hosted demo site's suggestion box. Granted to the admin and HR admin roles by
 * `release.ts`, and only on a deployment with DEMO_MODE on. Leaving a suggestion needs no
 * permission: any signed-in person of the organisation may, on their own behalf.
 */
export const demoPermissions = definePermissions({
  'demo.suggestion.read': 'Read the suggestions reviewers left on the demo site, and export them',
  'demo.suggestion.manage': 'Mark a suggestion as noted',
});
export type DemoPermission = keyof typeof demoPermissions;

export const DEMO_ROLE_GRANTS: Record<string, string[]> = {
  admin: ['demo.suggestion.read', 'demo.suggestion.manage'],
  hr_admin: ['demo.suggestion.read', 'demo.suggestion.manage'],
};
