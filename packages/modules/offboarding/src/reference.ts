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
import { absencePolicyPack } from './absence/policy';
import {
  ABSENCE_DOCUMENT_TYPE,
  ABSENCE_NOTICE_TEMPLATE_KEYS,
  ABSENCE_PAY_ENTITY,
  ABSENCE_RETURN_ENTITY,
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
  field('noticeDates', 'Notices sent on'),
];

const NOTICE_FIELDS = [
  field('employeeName', 'Employee name'),
  field('employeeCode', 'Employee code'),
  field('designation', 'Designation'),
  field('department', 'Department'),
  field('lastAttendedOn', 'Last attended on'),
  field('absentFrom', 'Absent from'),
  field('noticeNumber', 'Notice number'),
  field(
    'noticeHeading',
    'Notice heading (“Final notice” only where the policy sends more than one)',
  ),
  field('replyDays', 'Days to reply'),
  field('earlierNotices', 'Earlier notices'),
];

/** Invented starting wording of the absence notices; a company edits it in Settings. */
const NOTICES = {
  first: {
    name: 'Absence notice: first',
    subject: 'Your absence from work since {{absentFrom}}',
    body: `
<p class="subject">Your absence from work</p>
<p>Dear {{employeeName}} ({{employeeCode}}),</p>
<p>You work with us as <strong>{{designation}}</strong> in the {{department}} department. Our records show that you last attended on <strong>{{lastAttendedOn}}</strong> and have been absent since <strong>{{absentFrom}}</strong> without leave and without telling us why.</p>
<p>Please report to work, or write to us with the reason for your absence, within <strong>{{replyDays}} days</strong> of the day this notice is posted or handed to you. You can reply from your sign-in, by post or in person.</p>
<p>If you are unwell or in difficulty, tell us: we will hear you.</p>
<p>For the company, Human Resources</p>`,
  },
  reminder: {
    name: 'Absence notice: reminder',
    subject: 'Reminder: your absence from work since {{absentFrom}}',
    body: `
<p class="subject">Reminder about your absence (notice {{noticeNumber}})</p>
<p>Dear {{employeeName}} ({{employeeCode}}),</p>
<p>We wrote to you about your absence since <strong>{{absentFrom}}</strong> ({{earlierNotices}}). We have not heard from you in the time given.</p>
<p>Please report to work, or write to us with your reason, within <strong>{{replyDays}} days</strong> of the day this notice is posted or handed to you.</p>
<p>For the company, Human Resources</p>`,
  },
  final: {
    name: 'Absence notice: final',
    subject: '{{noticeHeading}}: your absence from work since {{absentFrom}}',
    body: `
<p class="subject">{{noticeHeading}} about your absence (notice {{noticeNumber}})</p>
<p>Dear {{employeeName}} ({{employeeCode}}),</p>
<p>You have been absent since <strong>{{absentFrom}}</strong> without leave. Earlier notices: {{earlierNotices}}.</p>
<p>Please report to work, or write to us with your reason, within <strong>{{replyDays}} days</strong> of the day this notice is posted or handed to you. If we do not hear from you, the company may treat you as having left the service without notice and end your employment from the last day you attended, <strong>{{lastAttendedOn}}</strong>. Your dues will be settled as company policy and the law require.</p>
<p>For the company, Human Resources</p>`,
  },
} as const;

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
  termination: {
    name: 'Termination of service letter',
    subject: 'End of your service: {{employeeName}}',
    body: `
<p class="subject">End of your service</p>
<p>Dear {{employeeName}} ({{employeeCode}}),</p>
<p>You stopped attending work as <strong>{{designation}}</strong> in the {{department}} department, and did not return after our notices of {{noticeDates}}.</p>
<p>Your employment has therefore ended, with <strong>{{lastWorkingDay}}</strong> as your last working day. Your dues will be settled, and your statement of settlement given to you, as company policy and the law require. Please return any company property you hold.</p>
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
    entityType: ABSENCE_RETURN_ENTITY,
    name: 'Return from absence without notice',
    steps: [
      { name: 'HR approves', approver: { kind: 'role' as const, ref: 'hr_admin' }, slaHours: 48 },
    ],
  },
  {
    entityType: ABSENCE_PAY_ENTITY,
    name: 'Pay during an absence',
    steps: [
      { name: 'HR approves', approver: { kind: 'role' as const, ref: 'hr_admin' }, slaHours: 48 },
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

  await documentTypeOnce(
    ctx,
    `offboarding:document-type:${ABSENCE_DOCUMENT_TYPE}`,
    ABSENCE_DOCUMENT_TYPE,
    () =>
      withScope(ctx.db, systemActor(orgId), async (s) => {
        const [type] = await s.tx
          .select({ id: documentTypes.id })
          .from(documentTypes)
          .where(and(eq(documentTypes.orgId, orgId), eq(documentTypes.key, ABSENCE_DOCUMENT_TYPE)));
        if (type) return false;
        await upsertDocumentType(s, {
          key: ABSENCE_DOCUMENT_TYPE,
          name: 'Absence record',
          allowedMediaTypes: ['application/pdf', 'image/png', 'image/jpeg', 'text/plain'],
          maxSizeBytes: 5 * 1024 * 1024,
          // Replies may name an illness; only those who read sensitive documents open them outside
          // the case.
          sensitive: true,
        });
        return true;
      }),
  );

  await packsReference(ctx, 'offboarding', [offboardingPolicyPack, absencePolicyPack]);

  const templates = [
    ...Object.entries(LETTERS).map(([kind, letter]) => ({
      key: LETTER_TEMPLATES[kind as keyof typeof LETTERS],
      letter,
      fields: FIELDS,
      documentTypeKey: LETTER_DOCUMENT_TYPE,
    })),
    ...Object.entries(NOTICES).map(([kind, letter]) => ({
      key: ABSENCE_NOTICE_TEMPLATE_KEYS[kind as keyof typeof NOTICES],
      letter,
      fields: NOTICE_FIELDS,
      documentTypeKey: ABSENCE_DOCUMENT_TYPE,
    })),
  ];
  for (const { key, letter, fields, documentTypeKey } of templates) {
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
          documentTypeKey,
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
        fields: fields.filter((f) => `${letter.subject}${letter.body}`.includes(`{{${f.key}}}`)),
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
