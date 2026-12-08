import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  documentTemplates,
  documentTemplateVersions,
  rolePermissions,
  roles,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion, systemActor, withScope } from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import {
  LETTER_DOCUMENT_TYPE,
  LETTER_TEMPLATES,
  MOVE_ENTITY,
  ROLE_GRANTS,
} from './permissions';
import { registerMovementsModule } from './register';

/*
 * Demo data of the movements module: permissions on the starter roles, the approval route (as
 * data), the letter document type and a demo letter template for each kind of move, published so
 * the demo makes letters. Idempotent.
 */

export const demoMovementId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:movements:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

const field = (key: string, label: string) => ({
  key,
  label,
  type: 'text' as const,
  required: true,
  sensitive: false,
});

const FIELDS = [
  field('employeeName', 'Employee name'),
  field('employeeCode', 'Employee code'),
  field('effectiveDate', 'Effective date'),
  field('fromTitle', 'Present title'),
  field('toTitle', 'New title'),
  field('fromDepartment', 'Present department'),
  field('toDepartment', 'New department'),
  field('fromGrade', 'Present grade'),
  field('toGrade', 'New grade'),
  field('fromLocation', 'Present place of work'),
  field('toLocation', 'New place of work'),
  field('reportingTo', 'Reporting to'),
];

const close = `
<p>All other terms of your employment stay as they are. Any change in pay is told to you separately in writing.</p>
<p>Please sign to acknowledge that you have received this letter.</p>
<p>For Human Resources</p>`;

const LETTERS = {
  transfer: {
    name: 'Transfer letter',
    subject: 'Your transfer from {{effectiveDate}}',
    body: `
<p class="subject">Transfer</p>
<p>Dear {{employeeName}} ({{employeeCode}}),</p>
<p>With effect from <strong>{{effectiveDate}}</strong> you are transferred from the {{fromDepartment}} department ({{fromLocation}}) to the <strong>{{toDepartment}}</strong> department ({{toLocation}}).</p>
<p>Your title will be {{toTitle}} in grade {{toGrade}}, and you will report to {{reportingTo}}.</p>`,
  },
  promotion: {
    name: 'Promotion letter',
    subject: 'Your promotion from {{effectiveDate}}',
    body: `
<p class="subject">Promotion</p>
<p>Dear {{employeeName}} ({{employeeCode}}),</p>
<p>We are pleased to promote you from {{fromTitle}} (grade {{fromGrade}}) to <strong>{{toTitle}}</strong> (grade <strong>{{toGrade}}</strong>) with effect from <strong>{{effectiveDate}}</strong>.</p>
<p>You will work in the {{toDepartment}} department and report to {{reportingTo}}.</p>`,
  },
  redesignation: {
    name: 'Redesignation letter',
    subject: 'Your new designation from {{effectiveDate}}',
    body: `
<p class="subject">Change of designation</p>
<p>Dear {{employeeName}} ({{employeeCode}}),</p>
<p>With effect from <strong>{{effectiveDate}}</strong> your designation changes from {{fromTitle}} to <strong>{{toTitle}}</strong>. Your grade and department do not change.</p>`,
  },
} as const;

export async function seedMovements(
  db: Database,
  orgId: string,
): Promise<{ permissions: number; templates: number }> {
  registerMovementsModule();
  const summary = { permissions: 0, templates: 0 };
  for (const [roleKey, list] of Object.entries(ROLE_GRANTS)) {
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const entry of list) {
      const [permission, limit] = typeof entry === 'string' ? [entry, null] : entry;
      const inserted = await db
        .insert(rolePermissions)
        .values({
          id: demoMovementId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
          scopeLimit: limit,
        })
        .onConflictDoNothing()
        .returning({ id: rolePermissions.id });
      summary.permissions += inserted.length;
    }
  }

  const workflowId = demoMovementId(`workflow:${MOVE_ENTITY}:v1`);
  const [workflow] = await db
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, workflowId)));
  if (!workflow) {
    await insertWorkflowVersion(
      db,
      orgId,
      {
        entityType: MOVE_ENTITY,
        name: 'Transfer, promotion or redesignation',
        effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
        fallbackRoleKey: 'admin',
        steps: [{ name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 }],
      },
      { id: workflowId },
    );
  }

  await withScope(db, systemActor(orgId), (s) =>
    upsertDocumentType(s, {
      key: LETTER_DOCUMENT_TYPE,
      name: 'Movement letter',
      allowedMediaTypes: ['application/pdf'],
      maxSizeBytes: 5 * 1024 * 1024,
      sensitive: false,
    }),
  );

  for (const [kind, letter] of Object.entries(LETTERS) as [
    keyof typeof LETTERS,
    (typeof LETTERS)[keyof typeof LETTERS],
  ][]) {
    const key = LETTER_TEMPLATES[kind];
    const templateId = demoMovementId(`template:${key}`);
    const inserted = await db
      .insert(documentTemplates)
      .values({
        id: templateId,
        orgId,
        key,
        kind: 'letter',
        name: letter.name,
        description: `${letter.name} (demo wording).`,
        numberKind: 'hr_letter',
        documentTypeKey: LETTER_DOCUMENT_TYPE,
      })
      .onConflictDoNothing()
      .returning({ id: documentTemplates.id });
    if (inserted.length === 0) continue;
    await db.insert(documentTemplateVersions).values({
      id: demoMovementId(`template:${key}:v1`),
      orgId,
      templateId,
      versionNo: 1,
      status: 'published',
      subject: letter.subject,
      bodyHtml: `${letter.body}${close}`,
      // A template declares exactly the fields its wording uses.
      fields: FIELDS.filter((f) =>
        `${letter.subject}${letter.body}${close}`.includes(`{{${f.key}}}`),
      ),
      options: {},
      publishedAt: new Date('2024-04-01T00:00:00+05:30'),
    });
    summary.templates += 1;
  }
  return summary;
}
