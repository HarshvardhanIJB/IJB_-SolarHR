import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  documentTypes,
  documentTemplates,
  documentTemplateVersions,
  rulePacks,
  rolePermissions,
  roles,
  ruleVersions,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion, systemActor, withScope } from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { ruleRepository } from '@solarhr/module-rules';
import {
  CHANGE_ENTITY,
  LETTER_DOCUMENT_TYPE,
  LETTER_TEMPLATES,
  POLICY_PACK,
  RESIGNATION_ENTITY,
  SEPARATION_ENTITY,
  TERMINATION_ENTITY,
} from './constants';
import { FORMER_ROLE, FORMER_ROLE_GRANTS, ROLE_GRANTS } from './permissions';
import { demoOffboardingPolicy, offboardingPolicyPack } from './policy';
import { registerOffboardingModule } from './register';

/*
 * Data of the offboarding module: permissions on the starter roles, the `former_employee` role,
 * the three approval routes (as data), the letter document type, a relieving and an experience
 * letter template (published, demo wording) and the policy pack, with invented demo values for a
 * demo organisation, seeded with origin `seed` so the rules tests' reset keeps it. Idempotent.
 */

export const demoOffboardingId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:offboarding:${name}`).digest('hex');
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
  field('designation', 'Designation'),
  field('department', 'Department'),
  field('serviceStart', 'In service since'),
  field('lastWorkingDay', 'Last working day'),
];

/** Demo wording. Neither letter names the reason for leaving, pay or any identifier. */
const LETTERS = {
  relieving: {
    name: 'Relieving letter',
    subject: 'Relieving letter: {{employeeName}}',
    body: `
<p class="subject">Relieving letter</p>
<p>Dear {{employeeName}} ({{employeeCode}}),</p>
<p>This is to confirm that you are relieved of your duties as <strong>{{designation}}</strong> in the {{department}} department at the close of business on <strong>{{lastWorkingDay}}</strong>.</p>
<p>We thank you for your work with us and wish you well.</p>
<p>For the company, authorised signatory</p>`,
  },
  experience: {
    name: 'Experience letter',
    subject: 'Experience letter: {{employeeName}}',
    body: `
<p class="subject">Experience letter</p>
<p>To whom it may concern,</p>
<p>This is to certify that {{employeeName}} ({{employeeCode}}) worked with us from <strong>{{serviceStart}}</strong> to <strong>{{lastWorkingDay}}</strong>, and last held the position of <strong>{{designation}}</strong> in the {{department}} department.</p>
<p>For the company, authorised signatory</p>`,
  },
} as const;

const WORKFLOWS = [
  {
    entityType: RESIGNATION_ENTITY,
    name: 'Resignation',
    steps: [
      {
        name: 'Manager accepts',
        approver: { kind: 'resolver' as const, ref: 'reporting_manager' },
        slaHours: 72,
      },
      { name: 'HR approves', approver: { kind: 'role' as const, ref: 'hr_admin' }, slaHours: 72 },
    ],
  },
  {
    entityType: TERMINATION_ENTITY,
    name: 'Termination, retrenchment or dismissal',
    steps: [
      { name: 'Approval', approver: { kind: 'role' as const, ref: 'hr_admin' }, slaHours: 72 },
    ],
  },
  {
    entityType: SEPARATION_ENTITY,
    name: 'Exit recorded by HR',
    steps: [
      { name: 'Approval', approver: { kind: 'role' as const, ref: 'hr_admin' }, slaHours: 72 },
    ],
  },
  {
    entityType: CHANGE_ENTITY,
    name: 'Exit withdrawal or new last working day',
    steps: [
      { name: 'HR approves', approver: { kind: 'role' as const, ref: 'hr_admin' }, slaHours: 48 },
    ],
  },
];

export async function seedOffboarding(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; templates: number; versions: number }> {
  registerOffboardingModule();
  const demoData = options.demoData ?? true;
  const summary = { permissions: 0, templates: 0, versions: 0 };

  const roleId = demoOffboardingId(`role:${orgId}:${FORMER_ROLE}`);
  await db
    .insert(roles)
    .values({
      id: roleId,
      orgId,
      key: FORMER_ROLE,
      name: 'Former employee',
      description:
        'Someone who has left: reads their own payslips, settlement statement and letters.',
      isSystem: true,
    })
    .onConflictDoNothing();
  const grants: Record<string, (string | [string, string])[]> = {
    ...ROLE_GRANTS,
    [FORMER_ROLE]: FORMER_ROLE_GRANTS,
  };
  for (const [roleKey, list] of Object.entries(grants)) {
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
          id: demoOffboardingId(`role-permission:${orgId}:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
          scopeLimit: limit as 'team' | 'self' | null,
        })
        .onConflictDoNothing()
        .returning({ id: rolePermissions.id });
      summary.permissions += inserted.length;
    }
  }

  for (const workflow of WORKFLOWS) {
    const id = demoOffboardingId(`workflow:${orgId}:${workflow.entityType}:v1`);
    const [found] = await db
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(
        and(
          eq(approvalWorkflows.orgId, orgId),
          eq(approvalWorkflows.entityType, workflow.entityType),
        ),
      );
    if (found) continue;
    await insertWorkflowVersion(
      db,
      orgId,
      {
        entityType: workflow.entityType,
        name: workflow.name,
        effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
        fallbackRoleKey: 'admin',
        steps: workflow.steps,
      },
      { id },
    );
  }

  await withScope(db, systemActor(orgId), async (s) => {
    // Only when missing: core's upsert rewrites and audits the row on every call.
    const [type] = await s.tx
      .select({ id: documentTypes.id })
      .from(documentTypes)
      .where(and(eq(documentTypes.orgId, orgId), eq(documentTypes.key, LETTER_DOCUMENT_TYPE)));
    if (!type)
      await upsertDocumentType(s, {
        key: LETTER_DOCUMENT_TYPE,
        name: 'Exit letter',
        allowedMediaTypes: ['application/pdf'],
        maxSizeBytes: 5 * 1024 * 1024,
        sensitive: false,
      });
    const repo = ruleRepository(s);
    const [pack] = await s.tx
      .select({ key: rulePacks.key })
      .from(rulePacks)
      .where(and(eq(rulePacks.orgId, orgId), eq(rulePacks.key, POLICY_PACK)));
    if (!pack) await repo.savePack(offboardingPolicyPack);
    const versions = await s.tx
      .select({ id: ruleVersions.id })
      .from(ruleVersions)
      .where(and(eq(ruleVersions.orgId, orgId), eq(ruleVersions.packKey, POLICY_PACK)));
    if (demoData && versions.length === 0) {
      await repo.saveVersionRow(demoOffboardingPolicy(), { origin: 'seed' });
      summary.versions += 1;
    }
  });

  for (const [kind, letter] of Object.entries(LETTERS) as [
    keyof typeof LETTERS,
    (typeof LETTERS)[keyof typeof LETTERS],
  ][]) {
    const key = LETTER_TEMPLATES[kind];
    const templateId = demoOffboardingId(`template:${orgId}:${key}`);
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
      id: demoOffboardingId(`template:${orgId}:${key}:v1`),
      orgId,
      templateId,
      versionNo: 1,
      status: 'published',
      subject: letter.subject,
      bodyHtml: letter.body,
      fields: FIELDS.filter((f) => `${letter.subject}${letter.body}`.includes(`{{${f.key}}}`)),
      options: {},
      publishedAt: new Date('2024-04-01T00:00:00+05:30'),
    });
    summary.templates += 1;
  }
  return summary;
}
