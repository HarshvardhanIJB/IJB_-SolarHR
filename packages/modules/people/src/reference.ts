import {
  documentTypeOnce,
  defineReferenceData,
  grantOnce,
  systemActor,
  withScope,
  workflowOnce,
  type GrantEntry,
  type ReferenceContext,
} from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { CHANGE_DOCUMENT_TYPE, PROFILE_CHANGE } from './change-requests';
import { registerPeopleModule } from './index';

/*
 * What profile change requests and celebrations (WP-55) need in an organisation, applied once per
 * organisation: the celebration permission on the starter roles, the approval workflow (as data)
 * and the document type for the papers sent with a request. (The identifier and bank change
 * workflows are core's.) Ids keep the `people-requests:` names the seed always used.
 */

import { OVERTIME_CLASS_ENTITY } from './overtime-class';
const CELEBRATIONS = 'people.celebrations.read';

/** Colleagues see each other's day: every staff role, at the scope the role is given. */
const CELEBRATION_GRANTS: Record<string, readonly GrantEntry[]> = {
  admin: [CELEBRATIONS],
  hr_admin: [CELEBRATIONS],
  hr_executive: [CELEBRATIONS],
  director: [CELEBRATIONS],
  payroll: [CELEBRATIONS],
  employee: [CELEBRATIONS],
  hiring_manager: [[CELEBRATIONS, 'team']],
  it_support: [CELEBRATIONS],
  office_admin: [CELEBRATIONS],
};

/** Returns how many role permissions were added. */
export async function applyPeopleReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'people', CELEBRATION_GRANTS, 'people-requests:');
  await workflowOnce(ctx, 'people', `people-requests:workflow:${PROFILE_CHANGE}:v1`, {
    entityType: PROFILE_CHANGE,
    name: 'Employee record change',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'admin',
    steps: [{ name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 }],
  });
  await workflowOnce(ctx, 'people', `people-requests:workflow:${OVERTIME_CLASS_ENTITY}:v1`, {
    entityType: OVERTIME_CLASS_ENTITY,
    name: 'Overtime class of a person',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'admin',
    steps: [{ name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 }],
  });
  await documentTypeOnce(
    ctx,
    `people:document-type:${CHANGE_DOCUMENT_TYPE}`,
    CHANGE_DOCUMENT_TYPE,
    () =>
      withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
        await upsertDocumentType(s, {
          key: CHANGE_DOCUMENT_TYPE,
          name: 'Supporting document for a record change',
          allowedMediaTypes: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
          maxSizeBytes: 5 * 1024 * 1024,
          sensitive: true,
        });
      }),
  );
  return permissions;
}

export const reference = defineReferenceData({
  module: 'people',
  register: registerPeopleModule,
  apply: async (ctx) => {
    await applyPeopleReference(ctx);
  },
});
