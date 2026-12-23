import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  documentTemplates,
  documentTemplateVersions,
  documentTypes,
  rolePermissions,
  roles,
} from '@solarhr/db';
import {
  documentTypeOnce,
  defineReferenceData,
  ensureRole,
  systemActor,
  withScope,
  workflowOnce,
  type ReferenceContext,
} from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { packsReference } from '@solarhr/module-rules';
import {
  CHANGE_ENTITY,
  LETTER_DOCUMENT_TYPE,
  LETTER_TEMPLATES,
  RESIGNATION_ENTITY,
  SEPARATION_ENTITY,
  TERMINATION_ENTITY,
} from './constants';
import { FORMER_ROLE, FORMER_ROLE_GRANTS, FORMER_ROLE_SPEC, ROLE_GRANTS } from './permissions';
import { offboardingPolicyPack } from './policy';
import { registerOffboardingModule } from './register';

/*
 * Offboarding's reference data, applied once per organisation: permissions on the starter roles,
 * the `former_employee` role, the four approval routes (as data), the letter document type, a
 * relieving and an experience letter template (published, starting wording an administrator
 * edits) and the policy pack (its shape only). Policy values are the company's own: a real site
 * enters them; the demo seed adds invented ones. In the demo the templates are described as demo
 * wording.
 */

/**
 * Row id of `<kind>:<rest>`. The demo's ids carry the organisation id after the kind (as this
 * module's seed always made them); a real site's ids are derived from its own id already.
 */
const rid = (ctx: ReferenceContext, kind: string, rest: string) =>
  ctx.id(ctx.demo ? `offboarding:${kind}:${ctx.orgId}:${rest}` : `offboarding:${kind}:${rest}`);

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

/** Starting wording. Neither letter names the reason for leaving, pay or any identifier. */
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

/** Returns how many role permissions and letter templates were added. */
export async function applyOffboardingReference(
  ctx: ReferenceContext,
): Promise<{ permissions: number; templates: number }> {
  const { orgId } = ctx;
  const summary = { permissions: 0, templates: 0 };

  await ctx.once(`offboarding:role:${FORMER_ROLE}`, async () => {
    const [existing] = await ctx.db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, FORMER_ROLE)));
    if (existing) return false;
    await ensureRole(ctx.db, orgId, FORMER_ROLE_SPEC, {
      role: rid(ctx, 'role', FORMER_ROLE),
      permission: (name) => rid(ctx, 'role-permission', `${FORMER_ROLE}:${name}`),
    });
    return true;
  });

  // Not grantOnce: this module's grant ids carry the organisation id in the demo (see `rid`).
  const grants: Record<string, (string | [string, string])[]> = {
    ...ROLE_GRANTS,
    [FORMER_ROLE]: FORMER_ROLE_GRANTS,
  };
  for (const [roleKey, list] of Object.entries(grants)) {
    const [role] = await ctx.db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    for (const entry of list) {
      const [permission, limit] = typeof entry === 'string' ? [entry, null] : entry;
      await ctx.once(`offboarding:grant:${roleKey}:${permission}`, async () => {
        if (!role) return false;
        const inserted = await ctx.db
          .insert(rolePermissions)
          .values({
            id: rid(ctx, 'role-permission', `${roleKey}:${permission}`),
            orgId,
            roleId: role.id,
            permission,
            scopeLimit: limit as 'team' | 'self' | null,
          })
          .onConflictDoNothing()
          .returning({ id: rolePermissions.id });
        summary.permissions += inserted.length;
        return inserted.length > 0;
      });
    }
  }

  for (const workflow of WORKFLOWS) {
    // Any workflow of the entity counts as there (not only the one with this id).
    const [found] = await ctx.db
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(
        and(
          eq(approvalWorkflows.orgId, orgId),
          eq(approvalWorkflows.entityType, workflow.entityType),
        ),
      );
    if (found) {
      await ctx.once(`offboarding:workflow:${workflow.entityType}:v1`, async () => false);
      continue;
    }
    const idName = ctx.demo
      ? `offboarding:workflow:${orgId}:${workflow.entityType}:v1`
      : `offboarding:workflow:${workflow.entityType}:v1`;
    await workflowOnce(ctx, 'offboarding', idName, {
      entityType: workflow.entityType,
      name: workflow.name,
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: 'admin',
      steps: workflow.steps,
    });
  }

  await documentTypeOnce(
    ctx,
    `offboarding:document-type:${LETTER_DOCUMENT_TYPE}`,
    LETTER_DOCUMENT_TYPE,
    () =>
      withScope(ctx.db, systemActor(orgId), async (s) => {
        // Only when missing: core's upsert rewrites and audits the row on every call.
        const [type] = await s.tx
          .select({ id: documentTypes.id })
          .from(documentTypes)
          .where(and(eq(documentTypes.orgId, orgId), eq(documentTypes.key, LETTER_DOCUMENT_TYPE)));
        if (type) return false;
        await upsertDocumentType(s, {
          key: LETTER_DOCUMENT_TYPE,
          name: 'Exit letter',
          allowedMediaTypes: ['application/pdf'],
          maxSizeBytes: 5 * 1024 * 1024,
          sensitive: false,
        });
        return true;
      }),
  );

  await packsReference(ctx, 'offboarding', [offboardingPolicyPack]);

  for (const [kind, letter] of Object.entries(LETTERS) as [
    keyof typeof LETTERS,
    (typeof LETTERS)[keyof typeof LETTERS],
  ][]) {
    const key = LETTER_TEMPLATES[kind];
    await ctx.once(`offboarding:template:${key}`, async () => {
      const templateId = rid(ctx, 'template', key);
      const inserted = await ctx.db
        .insert(documentTemplates)
        .values({
          id: templateId,
          orgId,
          key,
          kind: 'letter',
          name: letter.name,
          description: ctx.demo
            ? `${letter.name} (demo wording).`
            : `${letter.name} (starting wording).`,
          numberKind: 'hr_letter',
          documentTypeKey: LETTER_DOCUMENT_TYPE,
        })
        .onConflictDoNothing()
        .returning({ id: documentTemplates.id });
      if (inserted.length === 0) return false;
      await ctx.db.insert(documentTemplateVersions).values({
        id: rid(ctx, 'template', `${key}:v1`),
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
      return true;
    });
  }
  return summary;
}

export const reference = defineReferenceData({
  module: 'offboarding',
  register: registerOffboardingModule,
  apply: async (ctx) => {
    await applyOffboardingReference(ctx);
  },
});
