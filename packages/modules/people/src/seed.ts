import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import { approvalWorkflows, rolePermissions, roles, type Database } from '@solarhr/db';
import { insertWorkflowVersion, systemActor, withScope } from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { CHANGE_DOCUMENT_TYPE, PROFILE_CHANGE } from './change-requests';

/*
 * What profile change requests and celebrations (WP-55) need in an organisation: the celebration
 * permission on the starter roles, the approval workflow (as data) and the document type for the
 * papers sent with a request. Idempotent.
 */

const seededId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:people-requests:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

/** Colleagues see each other's day: every staff role, at the scope the role is given. */
const CELEBRATION_ROLES: [string, 'team' | null][] = [
  ['admin', null],
  ['hr_admin', null],
  ['hr_executive', null],
  ['director', null],
  ['payroll', null],
  ['employee', null],
  ['hiring_manager', 'team'],
  ['it_support', null],
  ['office_admin', null],
];

export async function seedPeopleRequests(
  db: Database,
  orgId: string,
): Promise<{ permissions: number }> {
  let permissions = 0;
  for (const [roleKey, limit] of CELEBRATION_ROLES) {
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    const inserted = await db
      .insert(rolePermissions)
      .values({
        id: seededId(`role-permission:${roleKey}:people.celebrations.read`),
        orgId,
        roleId: role.id,
        permission: 'people.celebrations.read',
        scopeLimit: limit,
      })
      .onConflictDoNothing()
      .returning({ id: rolePermissions.id });
    permissions += inserted.length;
  }
  const id = seededId(`workflow:${PROFILE_CHANGE}:v1`);
  const [existing] = await db
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, id)));
  if (!existing) {
    await insertWorkflowVersion(
      db,
      orgId,
      {
        entityType: PROFILE_CHANGE,
        name: 'Employee record change',
        effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
        fallbackRoleKey: 'admin',
        steps: [
          { name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 },
        ],
      },
      { id },
    );
  }
  await withScope(db, systemActor(orgId), (s) =>
    upsertDocumentType(s, {
      key: CHANGE_DOCUMENT_TYPE,
      name: 'Supporting document for a record change',
      allowedMediaTypes: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
      maxSizeBytes: 5 * 1024 * 1024,
      sensitive: true,
    }),
  );
  return { permissions };
}
