import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  documentTemplates,
  documentTemplateVersions,
  documentTypes,
  joiningPlanTemplates,
  joiningPolicies,
  joiningPolicyVersions,
  joiningSettings,
  joiningTaskTemplates,
  rolePermissions,
  roles,
  type Database,
  type Executor,
} from '@solarhr/db';
import { insertWorkflowVersion } from '@solarhr/core';
import { storeDocument, type DocumentDeps } from '@solarhr/core/documents';
import { systemActor, withScope } from '@solarhr/core';
import type { MergeField } from '@solarhr/core/templates';
import type { Condition } from './applicability';
import { simplePdf } from './pdf';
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
 * Reference data of joining (WP-18): permissions on the starter roles, two roles for task owners,
 * the numbers (reminder days, the welcome window, the limit on probation), task templates, welcome
 * plans, policies with short invented texts, undertaking templates, the two probation letter
 * templates (as drafts: HR publishes them through the template approval), document types and the
 * two approval workflows. Every value here is an invented demo value that an administrator replaces
 * with the company's own: policy lives in data, never in code. Idempotent.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:joining:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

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

const when = (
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

/** Invented demo templates: what to prepare for a joiner. The company edits these in the settings. */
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

interface DemoPlan {
  key: string;
  title: string;
  location?: 'head_office' | 'branch' | 'project_site';
  items: { when: 'first_day' | 'first_week'; time?: string; text: string }[];
}

export const DEMO_PLANS: DemoPlan[] = [
  {
    key: 'plan_general',
    title: 'Your first days',
    items: [
      {
        when: 'first_day',
        time: '09:30',
        text: 'Meet HR at reception for your identity card and laptop.',
      },
      { when: 'first_day', time: '11:00', text: 'Meet your manager and your team.' },
      { when: 'first_day', time: '14:00', text: 'Company induction: who we are and how we work.' },
      { when: 'first_week', text: 'Complete your policies and the remaining documents.' },
      { when: 'first_week', text: 'Sit with your buddy and learn the tools your team uses.' },
    ],
  },
  {
    key: 'plan_site',
    title: 'Your first days at a project site',
    location: 'project_site',
    items: [
      {
        when: 'first_day',
        time: '08:00',
        text: 'Report to the site office with your protective equipment.',
      },
      { when: 'first_day', time: '09:00', text: 'Site safety briefing with the site supervisor.' },
      { when: 'first_day', time: '11:00', text: 'Walk the site with your manager.' },
      { when: 'first_week', text: 'Shadow the site team and learn the daily reporting.' },
      { when: 'first_week', text: 'Complete your safety undertaking and the remaining documents.' },
    ],
  },
];

interface DemoPolicy {
  key: string;
  title: string;
  description: string;
  kind: 'document' | 'undertaking';
  timing: 'before_joining' | 'after_joining';
  dueDays?: number;
  conditions?: Condition[];
  template?: string;
  text?: string[];
}

/** Short invented policy texts. The real wording is the company's to load through the library. */
export const DEMO_POLICIES: DemoPolicy[] = [
  {
    key: 'code_of_conduct',
    title: 'Code of conduct',
    description: 'How we behave with each other, with customers and with the company’s property.',
    kind: 'document',
    timing: 'before_joining',
    text: [
      'Treat everyone with respect.',
      'Use company property only for company work.',
      'Report anything that looks wrong to your manager or to HR.',
      'This is an invented demo text. The company loads its own wording.',
    ],
  },
  {
    key: 'posh_policy',
    title: 'Prevention of sexual harassment',
    description: 'What is not acceptable at work and how to raise a concern safely.',
    kind: 'document',
    timing: 'before_joining',
    text: [
      'Harassment of any kind is not acceptable.',
      'Concerns can be raised with the internal committee in confidence.',
      'Nobody is treated unfairly for raising a concern in good faith.',
      'This is an invented demo text. The company loads its own wording.',
    ],
  },
  {
    key: 'it_use_policy',
    title: 'IT and information security use',
    description: 'How to use your laptop, email and company data safely.',
    kind: 'document',
    timing: 'before_joining',
    text: [
      'Keep your password to yourself.',
      'Do not copy company data to personal devices or accounts.',
      'Lock your screen when you step away.',
      'This is an invented demo text. The company loads its own wording.',
    ],
  },
  {
    key: 'leave_attendance_policy',
    title: 'Leave and attendance rules',
    description: 'Working hours, how to apply for leave and how attendance is recorded.',
    kind: 'document',
    timing: 'after_joining',
    dueDays: 7,
    text: [
      'Mark your attendance every working day.',
      'Apply for leave in advance wherever you can.',
      'Your manager approves leave; HR keeps the record.',
      'This is an invented demo text. The company loads its own wording.',
    ],
  },
  {
    key: 'site_safety_undertaking',
    title: 'Site safety and mobility undertaking',
    description: 'Your promise to follow site safety rules and travel safely between sites.',
    kind: 'document',
    timing: 'before_joining',
    conditions: [when('postingKind', 'eq', 'site')],
    text: [
      'I will wear the protective equipment on site at all times.',
      'I will follow the instructions of the site supervisor.',
      'I will not enter an area I have not been cleared for.',
      'This is an invented demo text. The company loads its own wording.',
    ],
  },
  {
    key: 'confidentiality_ip',
    title: 'Confidentiality and intellectual property undertaking',
    description:
      'Your promise to keep company information confidential and to leave your work product with the company.',
    kind: 'undertaking',
    timing: 'before_joining',
    template: TEMPLATES.confidentiality,
  },
  {
    key: 'conflict_of_interest',
    title: 'Conflict of interest declaration',
    description: 'Tell us about any interest that could conflict with your work here.',
    kind: 'undertaking',
    timing: 'before_joining',
    template: TEMPLATES.conflict,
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

interface DemoTemplate {
  key: string;
  name: string;
  subject: string;
  fields: MergeField[];
  bodyHtml: string;
  documentTypeKey: string;
  publish: boolean;
}

export const TEMPLATE_DEFS: DemoTemplate[] = [
  {
    key: TEMPLATES.confidentiality,
    name: 'Confidentiality and intellectual property undertaking (invented demo wording)',
    subject: 'Confidentiality and intellectual property undertaking',
    documentTypeKey: DOCUMENT_TYPES.copy,
    publish: true,
    fields: person([text('joiningDate', 'Date of joining')]),
    bodyHtml: `<p class="subject">Confidentiality and intellectual property undertaking</p>
<table class="details">
<tr><td class="label">Name</td><td>{{employeeName}}</td></tr>
<tr><td class="label">Position</td><td>{{positionTitle}}</td></tr>
<tr><td class="label">Department</td><td>{{department}}</td></tr>
<tr><td class="label">Date of joining</td><td>{{joiningDate}}</td></tr>
</table>
<p>I, the undersigned, promise {{@entityName}} that I will keep confidential everything I learn about its customers, projects, prices and methods, during my employment and afterwards.</p>
<p>I agree that work I create for the company in the course of my employment belongs to the company.</p>
<p class="muted">This is an invented demo wording. The company's own wording replaces it.</p>`,
  },
  {
    key: TEMPLATES.conflict,
    name: 'Conflict of interest declaration (invented demo wording)',
    subject: 'Conflict of interest declaration',
    documentTypeKey: DOCUMENT_TYPES.copy,
    publish: true,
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
<p style="white-space:pre-line">{{disclosure}}</p>
<p class="muted">This is an invented demo wording. The company's own wording replaces it.</p>`,
  },
  {
    key: TEMPLATES.confirmationLetter,
    name: 'Confirmation letter (invented demo wording, draft)',
    subject: 'Confirmation of employment',
    documentTypeKey: DOCUMENT_TYPES.letter,
    publish: false,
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
    name: 'Probation extension letter (invented demo wording, draft)',
    subject: 'Extension of probation',
    documentTypeKey: DOCUMENT_TYPES.letter,
    publish: false,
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

export interface JoiningSeedSummary {
  permissions: number;
  tasks: number;
  policies: number;
}

async function seedReference(tx: Executor, orgId: string): Promise<JoiningSeedSummary> {
  let permissions = 0;
  for (const role of TASK_ROLES) {
    await tx
      .insert(roles)
      .values({
        id: demoId(`role:${role.key}`),
        orgId,
        key: role.key,
        name: role.name,
        description: 'Owns joining tasks',
        isSystem: false,
      })
      .onConflictDoNothing();
  }
  for (const [roleKey, list] of Object.entries(ROLE_GRANTS)) {
    const [role] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const entry of list) {
      const [permission, limit] = typeof entry === 'string' ? [entry, null] : entry;
      const inserted = await tx
        .insert(rolePermissions)
        .values({
          id: demoId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
          scopeLimit: limit,
        })
        .onConflictDoNothing()
        .returning({ id: rolePermissions.id });
      permissions += inserted.length;
    }
  }

  await tx
    .insert(joiningSettings)
    .values({
      id: demoId('settings'),
      orgId,
      taskReminderDays: DEMO_TASK_REMINDER_DAYS,
      policyReminderDays: DEMO_POLICY_REMINDER_DAYS,
      probationReminderDays: DEMO_PROBATION_REMINDER_DAYS,
      probationDueSoonDays: DEMO_PROBATION_DUE_SOON_DAYS,
      welcomeDaysAfterJoining: DEMO_WELCOME_DAYS_AFTER_JOINING,
      probationMaxTotalMonths: DEMO_PROBATION_MAX_TOTAL_MONTHS,
      signingWindowDays: DEMO_SIGNING_WINDOW_DAYS,
    })
    .onConflictDoNothing();

  let tasks = 0;
  let order = 0;
  for (const task of DEMO_TASKS) {
    order += 10;
    const inserted = await tx
      .insert(joiningTaskTemplates)
      .values({
        id: demoId(`task:${task.key}`),
        orgId,
        key: task.key,
        title: task.title,
        description: task.description,
        ownerKind: task.ownerKind,
        ownerRoleKey: task.ownerRoleKey ?? null,
        dueOffsetDays: task.dueOffsetDays,
        conditions: (task.conditions ?? []) as unknown[],
        blocksConversion: task.blocks ?? false,
        sortOrder: order,
        effectiveFrom: FROM,
      })
      .onConflictDoNothing()
      .returning({ id: joiningTaskTemplates.id });
    tasks += inserted.length;
  }
  order = 0;
  for (const plan of DEMO_PLANS) {
    order += 10;
    await tx
      .insert(joiningPlanTemplates)
      .values({
        id: demoId(`plan:${plan.key}`),
        orgId,
        key: plan.key,
        title: plan.title,
        locationKind: plan.location ?? null,
        items: plan.items as unknown[],
        sortOrder: order,
        effectiveFrom: FROM,
      })
      .onConflictDoNothing();
  }

  const types = [
    { key: DOCUMENT_TYPES.policy, name: 'Joining: company policy' },
    { key: DOCUMENT_TYPES.copy, name: 'Joining: policy or undertaking signed by a person' },
    { key: DOCUMENT_TYPES.report, name: 'Joining: joining report' },
    { key: DOCUMENT_TYPES.letter, name: 'Joining: confirmation and probation letters' },
  ];
  for (const type of types) {
    await tx
      .insert(documentTypes)
      .values({
        id: demoId(`document-type:${type.key}`),
        orgId,
        key: type.key,
        name: type.name,
        allowedMediaTypes: [PDF],
        maxSizeBytes: 8 * MB,
        retentionDays: 2920,
        sensitive: false,
      })
      .onConflictDoNothing();
  }

  for (const def of TEMPLATE_DEFS) {
    const id = demoId(`template:${def.key}`);
    await tx
      .insert(documentTemplates)
      .values({
        id,
        orgId,
        key: def.key,
        kind: 'letter',
        name: def.name,
        description:
          'Invented demo wording. The company replaces it with its own through the template service.',
        numberKind: null,
        documentTypeKey: def.documentTypeKey,
      })
      .onConflictDoNothing();
    const versionId = demoId(`template:${def.key}:v1`);
    const [existing] = await tx
      .select({ id: documentTemplateVersions.id })
      .from(documentTemplateVersions)
      .where(
        and(eq(documentTemplateVersions.orgId, orgId), eq(documentTemplateVersions.id, versionId)),
      );
    if (!existing)
      await tx.insert(documentTemplateVersions).values({
        id: versionId,
        orgId,
        templateId: id,
        versionNo: 1,
        status: def.publish ? 'published' : 'draft',
        subject: def.subject,
        bodyHtml: def.bodyHtml,
        fields: def.fields as never,
        options: {},
        ...(def.publish ? { publishedAt: new Date('2024-04-01T00:00:00+05:30') } : {}),
      });
  }
  return { permissions, tasks, policies: DEMO_POLICIES.length };
}

const WORKFLOWS = [
  { entityType: CONVERSION_APPROVAL, name: 'Conversion of a joiner into an employee (HR review)' },
  { entityType: PROBATION_APPROVAL, name: 'Probation decision (HR review)' },
];

/**
 * The policy library: policies with a version each. Document policies are made as short PDFs and
 * stored through core documents (so they exist in the store, not just as rows); undertakings point
 * at their core template.
 */
async function seedPolicies(db: Database, orgId: string, deps: DocumentDeps) {
  let order = 0;
  for (const policy of DEMO_POLICIES) {
    order += 10;
    const policyId = demoId(`policy:${policy.key}`);
    await db
      .insert(joiningPolicies)
      .values({
        id: policyId,
        orgId,
        key: policy.key,
        title: policy.title,
        description: policy.description,
        kind: policy.kind,
        requiresAcknowledgement: true,
        conditions: (policy.conditions ?? []) as unknown[],
        timing: policy.timing,
        dueDaysAfterJoining: policy.timing === 'after_joining' ? (policy.dueDays ?? 7) : null,
        sortOrder: order,
        effectiveFrom: FROM,
      })
      .onConflictDoNothing();
    const [version] = await db
      .select({ id: joiningPolicyVersions.id })
      .from(joiningPolicyVersions)
      .where(
        and(eq(joiningPolicyVersions.policyId, policyId), eq(joiningPolicyVersions.versionNo, 1)),
      );
    if (version) continue;
    let documentId: string | null = null;
    if (policy.kind === 'document') {
      documentId = await withScope(db, systemActor(orgId), async (s) => {
        const { document } = await storeDocument(
          s,
          {
            typeKey: DOCUMENT_TYPES.policy,
            ownerEntityType: 'joining.policy',
            ownerEntityId: policyId,
            title: policy.title,
            fileName: `${policy.key}.pdf`,
            mediaType: PDF,
            bytes: simplePdf(policy.title, policy.text ?? []),
          },
          deps,
        );
        return document.id;
      });
    }
    await db.insert(joiningPolicyVersions).values({
      id: demoId(`policy:${policy.key}:v1`),
      orgId,
      policyId,
      versionNo: 1,
      documentId,
      templateKey: policy.kind === 'undertaking' ? (policy.template ?? null) : null,
      summary: 'First version (invented demo text)',
      effectiveFrom: FROM,
    });
  }
}

export async function seedJoining(
  db: Database,
  orgId: string,
  deps: DocumentDeps = {},
): Promise<JoiningSeedSummary> {
  const summary = await db.transaction((tx) => seedReference(tx, orgId));
  for (const workflow of WORKFLOWS) {
    const id = demoId(`workflow:${workflow.entityType}:v1`);
    const [existing] = await db
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, id)));
    if (existing) continue;
    await insertWorkflowVersion(
      db,
      orgId,
      {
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
      },
      { id },
    );
  }
  await seedPolicies(db, orgId, deps);
  return summary;
}
