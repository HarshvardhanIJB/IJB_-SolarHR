import { and, eq } from '@solarhr/db/orm';
import {
  documentTemplates,
  documentTemplateVersions,
  documentTypes,
  joiningSettings,
  joiningTaskTemplates,
  roles,
  type Database,
} from '@solarhr/db';
import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import type { MergeField } from '@solarhr/core/templates';
import type { Condition } from './applicability';
import {
  CONVERSION_APPROVAL,
  DOCUMENT_TYPES,
  PROBATION_APPROVAL,
  ROLE_GRANTS,
  TASK_ROLES,
  TEMPLATES,
} from './permissions';
import './register';

/*
 * Joining's reference data (WP-18), applied once per organisation: two roles for task owners,
 * grants on the starter roles, the settings row (reminder days, the welcome window, the limit on
 * probation), the task templates, the document types, the undertaking templates and the two
 * probation letter templates (as drafts: HR publishes them through the template approval), and the
 * two approval workflows. All are starting values an administrator changes. Welcome plans and the
 * policy library with its invented texts are demo data (seed.ts).
 */

export const DEMO_TASK_REMINDER_DAYS = [3, 1, 0];
export const DEMO_POLICY_REMINDER_DAYS = [3, 1, 0];
export const DEMO_PROBATION_REMINDER_DAYS = [30, 14, 7];
export const DEMO_PROBATION_DUE_SOON_DAYS = 30;
export const DEMO_WELCOME_DAYS_AFTER_JOINING = 14;
export const DEMO_PROBATION_MAX_TOTAL_MONTHS = 12;
export const DEMO_SIGNING_WINDOW_DAYS = 30;
const FROM = '2024-04-01';
const PDF = 'application/pdf';
const MB = 1024 * 1024;

export const when = (
  fact: Condition['fact'],
  op: Condition['op'],
  value: Condition['value'],
): Condition => ({
  fact,
  op,
  value,
});

interface DemoTask {
  key: string;
  title: string;
  description: string;
  ownerKind: 'hr' | 'reporting_manager' | 'role' | 'buddy' | 'joiner';
  ownerRoleKey?: string;
  dueOffsetDays: number;
  blocks?: boolean;
  conditions?: Condition[];
}

/** Starting task templates: what to prepare for a joiner. The company edits these in the settings. */
export const DEMO_TASKS: DemoTask[] = [
  {
    key: 'laptop',
    title: 'Issue a laptop',
    description: 'Set up a laptop with the standard software and keep it ready for the first day.',
    ownerKind: 'role',
    ownerRoleKey: 'it_support',
    dueOffsetDays: -2,
    blocks: true,
  },
  {
    key: 'email_account',
    title: 'Create the email account',
    description: 'Create the work email account the joiner will be given on the first day.',
    ownerKind: 'role',
    ownerRoleKey: 'it_support',
    dueOffsetDays: -3,
    blocks: true,
  },
  {
    key: 'sim_card',
    title: 'Issue a SIM card',
    description: 'Hand over the company SIM card with the first-day kit.',
    ownerKind: 'role',
    ownerRoleKey: 'it_support',
    dueOffsetDays: 0,
  },
  {
    key: 'identity_card',
    title: 'Prepare the identity card',
    description: 'Print the identity card from the photograph in the joiner’s documents.',
    ownerKind: 'role',
    ownerRoleKey: 'office_admin',
    dueOffsetDays: -1,
  },
  {
    key: 'desk',
    title: 'Arrange a desk',
    description: 'Reserve a desk near the team and label it.',
    ownerKind: 'role',
    ownerRoleKey: 'office_admin',
    dueOffsetDays: -2,
    conditions: [when('postingKind', 'eq', 'office')],
  },
  {
    key: 'protective_equipment',
    title: 'Issue protective equipment',
    description: 'Helmet, shoes, gloves and vest for the site visit.',
    ownerKind: 'role',
    ownerRoleKey: 'office_admin',
    dueOffsetDays: -2,
    blocks: true,
    conditions: [when('postingKind', 'eq', 'site')],
  },
  {
    key: 'induction',
    title: 'Plan the induction',
    description: 'Book the induction sessions for the first week and tell the joiner the times.',
    ownerKind: 'hr',
    dueOffsetDays: -3,
    blocks: true,
  },
  {
    key: 'team_introduction',
    title: 'Introduce the joiner to the team',
    description: 'Tell the team who is joining and plan a short introduction on the first morning.',
    ownerKind: 'reporting_manager',
    dueOffsetDays: -1,
  },
  {
    key: 'first_week_plan',
    title: 'Set the first-week goals',
    description: 'Write down what the joiner should learn and deliver in the first week.',
    ownerKind: 'reporting_manager',
    dueOffsetDays: -1,
  },
  {
    key: 'buddy_welcome',
    title: 'Welcome your buddy on the first day',
    description:
      'Meet the joiner at the start of the day, show them around and answer first questions.',
    ownerKind: 'buddy',
    dueOffsetDays: 0,
  },
  {
    key: 'bring_originals',
    title: 'Bring your original certificates',
    description: 'Bring the originals of the documents HR asked to see.',
    ownerKind: 'joiner',
    dueOffsetDays: 0,
  },
];

const person = (extra: MergeField[] = []): MergeField[] => [
  { key: 'employeeName', label: 'Employee name', type: 'text', required: true, sensitive: false },
  { key: 'positionTitle', label: 'Position', type: 'text', required: false, sensitive: false },
  { key: 'department', label: 'Department', type: 'text', required: false, sensitive: false },
  ...extra,
];
const text = (key: string, label: string): MergeField => ({
  key,
  label,
  type: 'text',
  required: false,
  sensitive: false,
});

/** The line the demo adds at the end of the undertakings' wording. */
const DEMO_NOTE = `
<p class="muted">This is an invented demo wording. The company's own wording replaces it.</p>`;

interface TemplateDef {
  key: string;
  /** The name on a real site; the demo's name says the wording is invented. */
  name: string;
  demoName: string;
  subject: string;
  fields: MergeField[];
  bodyHtml: string;
  /** The demo's wording ends with DEMO_NOTE. */
  demoNote: boolean;
  documentTypeKey: string;
  publish: boolean;
}

export const TEMPLATE_DEFS: TemplateDef[] = [
  {
    key: TEMPLATES.confidentiality,
    name: 'Confidentiality and intellectual property undertaking',
    demoName: 'Confidentiality and intellectual property undertaking (invented demo wording)',
    subject: 'Confidentiality and intellectual property undertaking',
    documentTypeKey: DOCUMENT_TYPES.copy,
    publish: true,
    demoNote: true,
    fields: person([text('joiningDate', 'Date of joining')]),
    bodyHtml: `<p class="subject">Confidentiality and intellectual property undertaking</p>
<table class="details">
<tr><td class="label">Name</td><td>{{employeeName}}</td></tr>
<tr><td class="label">Position</td><td>{{positionTitle}}</td></tr>
<tr><td class="label">Department</td><td>{{department}}</td></tr>
<tr><td class="label">Date of joining</td><td>{{joiningDate}}</td></tr>
</table>
<p>I, the undersigned, promise {{@entityName}} that I will keep confidential everything I learn about its customers, projects, prices and methods, during my employment and afterwards.</p>
<p>I agree that work I create for the company in the course of my employment belongs to the company.</p>`,
  },
  {
    key: TEMPLATES.conflict,
    name: 'Conflict of interest declaration',
    demoName: 'Conflict of interest declaration (invented demo wording)',
    subject: 'Conflict of interest declaration',
    documentTypeKey: DOCUMENT_TYPES.copy,
    publish: true,
    demoNote: true,
    fields: person([
      text('joiningDate', 'Date of joining'),
      {
        key: 'disclosure',
        label: 'Disclosure',
        type: 'multiline',
        required: false,
        sensitive: false,
        maxLength: 2000,
      },
    ]),
    bodyHtml: `<p class="subject">Conflict of interest declaration</p>
<table class="details">
<tr><td class="label">Name</td><td>{{employeeName}}</td></tr>
<tr><td class="label">Position</td><td>{{positionTitle}}</td></tr>
<tr><td class="label">Department</td><td>{{department}}</td></tr>
<tr><td class="label">Date of joining</td><td>{{joiningDate}}</td></tr>
</table>
<p>I declare any interest of mine or of my close family in a supplier, customer or competitor of {{@entityName}}, or any other work I do, that could conflict with my duties.</p>
<h3>My disclosure</h3>
<p style="white-space:pre-line">{{disclosure}}</p>`,
  },
  {
    key: TEMPLATES.confirmationLetter,
    name: 'Confirmation letter',
    demoName: 'Confirmation letter (invented demo wording, draft)',
    subject: 'Confirmation of employment',
    documentTypeKey: DOCUMENT_TYPES.letter,
    publish: false,
    demoNote: false,
    fields: person([
      text('employeeCode', 'Employee code'),
      text('joiningDate', 'Date of joining'),
      text('confirmationDate', 'Date of confirmation'),
    ]),
    bodyHtml: `<p class="subject">Confirmation of employment</p>
<p>Dear {{employeeName}},</p>
<p>We are pleased to confirm your employment as {{positionTitle}} in {{department}} (employee code {{employeeCode}}), who joined on {{joiningDate}}, with effect from {{confirmationDate}}.</p>
<p>All other terms of your appointment stay as they are. Thank you for your work so far.</p>
<p>For {{@entityName}}</p>`,
  },
  {
    key: TEMPLATES.extensionLetter,
    name: 'Probation extension letter',
    demoName: 'Probation extension letter (invented demo wording, draft)',
    subject: 'Extension of probation',
    documentTypeKey: DOCUMENT_TYPES.letter,
    publish: false,
    demoNote: false,
    fields: person([
      text('employeeCode', 'Employee code'),
      text('previousEndDate', 'Earlier end of probation'),
      text('newEndDate', 'New end of probation'),
      text('extensionMonths', 'Months added'),
    ]),
    bodyHtml: `<p class="subject">Extension of probation</p>
<p>Dear {{employeeName}},</p>
<p>Your probation as {{positionTitle}} in {{department}} (employee code {{employeeCode}}) was due to end on {{previousEndDate}}. We have extended it by {{extensionMonths}} month(s); it now ends on {{newEndDate}}.</p>
<p>Your manager will review your progress again before the new date.</p>
<p>For {{@entityName}}</p>`,
  },
];

const DOCUMENT_TYPE_DEFS = [
  { key: DOCUMENT_TYPES.policy, name: 'Joining: company policy' },
  { key: DOCUMENT_TYPES.copy, name: 'Joining: policy or undertaking signed by a person' },
  { key: DOCUMENT_TYPES.report, name: 'Joining: joining report' },
  { key: DOCUMENT_TYPES.letter, name: 'Joining: confirmation and probation letters' },
];

const WORKFLOWS = [
  { entityType: CONVERSION_APPROVAL, name: 'Conversion of a joiner into an employee (HR review)' },
  { entityType: PROBATION_APPROVAL, name: 'Probation decision (HR review)' },
];

/** Returns how many role permissions and task templates were added. */
export async function applyJoiningReference(
  ctx: ReferenceContext,
): Promise<{ permissions: number; tasks: number }> {
  const { db, orgId } = ctx;
  for (const role of TASK_ROLES) {
    await ctx.once(`joining:role:${role.key}`, async () => {
      const inserted = await db
        .insert(roles)
        .values({
          id: ctx.id(`joining:role:${role.key}`),
          orgId,
          key: role.key,
          name: role.name,
          description: 'Owns joining tasks',
          isSystem: false,
        })
        .onConflictDoNothing()
        .returning({ id: roles.id });
      return inserted.length > 0;
    });
  }
  const permissions = await grantOnce(ctx, 'joining', ROLE_GRANTS);

  // No neutral values exist for these numbers (no column default); the module needs the row.
  await ctx.once('joining:setting:settings', async () => {
    const inserted = await db
      .insert(joiningSettings)
      .values({
        id: ctx.id('joining:settings'),
        orgId,
        taskReminderDays: DEMO_TASK_REMINDER_DAYS,
        policyReminderDays: DEMO_POLICY_REMINDER_DAYS,
        probationReminderDays: DEMO_PROBATION_REMINDER_DAYS,
        probationDueSoonDays: DEMO_PROBATION_DUE_SOON_DAYS,
        welcomeDaysAfterJoining: DEMO_WELCOME_DAYS_AFTER_JOINING,
        probationMaxTotalMonths: DEMO_PROBATION_MAX_TOTAL_MONTHS,
        signingWindowDays: DEMO_SIGNING_WINDOW_DAYS,
      })
      .onConflictDoNothing()
      .returning({ id: joiningSettings.id });
    return inserted.length > 0;
  });

  let tasks = 0;
  for (const [index, task] of DEMO_TASKS.entries()) {
    await ctx.once(`joining:task-template:${task.key}`, async () => {
      const inserted = await db
        .insert(joiningTaskTemplates)
        .values({
          id: ctx.id(`joining:task:${task.key}`),
          orgId,
          key: task.key,
          title: task.title,
          description: task.description,
          ownerKind: task.ownerKind,
          ownerRoleKey: task.ownerRoleKey ?? null,
          dueOffsetDays: task.dueOffsetDays,
          conditions: (task.conditions ?? []) as unknown[],
          blocksConversion: task.blocks ?? false,
          sortOrder: (index + 1) * 10,
          effectiveFrom: FROM,
        })
        .onConflictDoNothing()
        .returning({ id: joiningTaskTemplates.id });
      tasks += inserted.length;
      return inserted.length > 0;
    });
  }

  for (const type of DOCUMENT_TYPE_DEFS) {
    await ctx.once(`joining:document-type:${type.key}`, async () => {
      const inserted = await db
        .insert(documentTypes)
        .values({
          shipped: true,
          id: ctx.id(`joining:document-type:${type.key}`),
          orgId,
          key: type.key,
          name: type.name,
          allowedMediaTypes: [PDF],
          maxSizeBytes: 8 * MB,
          retentionDays: 2920,
          sensitive: false,
        })
        .onConflictDoNothing()
        .returning({ id: documentTypes.id });
      return inserted.length > 0;
    });
  }

  for (const def of TEMPLATE_DEFS) {
    await ctx.once(`joining:template:${def.key}`, async () => {
      const id = ctx.id(`joining:template:${def.key}`);
      const inserted = await db
        .insert(documentTemplates)
        .values({
          id,
          orgId,
          key: def.key,
          kind: 'letter',
          name: ctx.demo ? def.demoName : def.name,
          description: ctx.demo
            ? 'Invented demo wording. The company replaces it with its own through the template service.'
            : 'Starting wording. The company replaces it with its own through the template service.',
          numberKind: null,
          documentTypeKey: def.documentTypeKey,
        })
        .onConflictDoNothing()
        .returning({ id: documentTemplates.id });
      // The key is already held by a template of the organisation's own: adopt it, add nothing.
      if (inserted.length === 0 && !(await ownsTemplate(db, id))) return false;
      const versionId = ctx.id(`joining:template:${def.key}:v1`);
      const [existing] = await db
        .select({ id: documentTemplateVersions.id })
        .from(documentTemplateVersions)
        .where(
          and(
            eq(documentTemplateVersions.orgId, orgId),
            eq(documentTemplateVersions.id, versionId),
          ),
        );
      if (existing) return inserted.length > 0;
      await db.insert(documentTemplateVersions).values({
        id: versionId,
        orgId,
        templateId: id,
        versionNo: 1,
        status: def.publish ? 'published' : 'draft',
        subject: def.subject,
        bodyHtml: ctx.demo && def.demoNote ? def.bodyHtml + DEMO_NOTE : def.bodyHtml,
        fields: def.fields as never,
        options: {},
        ...(def.publish ? { publishedAt: new Date('2024-04-01T00:00:00+05:30') } : {}),
      });
      return true;
    });
  }

  for (const workflow of WORKFLOWS) {
    await workflowOnce(ctx, 'joining', `joining:workflow:${workflow.entityType}:v1`, {
      entityType: workflow.entityType,
      name: workflow.name,
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: 'admin',
      steps: [
        {
          name: 'HR review',
          approver: { kind: 'role', ref: 'hr_admin' },
          mode: 'any',
          conditions: [],
          slaHours: 48,
          escalateAfterHours: 24,
        },
      ],
    });
  }
  return { permissions, tasks };
}

export const reference = defineReferenceData({
  module: 'joining',
  apply: async (ctx) => {
    await applyJoiningReference(ctx);
  },
});

/** True when the template row with this id exists (the one this reference data made). */
async function ownsTemplate(db: Database, id: string): Promise<boolean> {
  const [row] = await db
    .select({ id: documentTemplates.id })
    .from(documentTemplates)
    .where(eq(documentTemplates.id, id));
  return Boolean(row);
}
