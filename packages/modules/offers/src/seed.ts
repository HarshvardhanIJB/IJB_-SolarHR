import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  documentTemplates,
  documentTemplateVersions,
  documentTypes,
  messageTemplates,
  offerSettings,
  rolePermissions,
  roles,
  sequenceFormats,
  type Database,
  type Executor,
} from '@solarhr/db';
import { insertWorkflowVersion } from '@solarhr/core';
import {
  APPOINTMENT_LETTER_DOCUMENT_TYPE,
  APPOINTMENT_LETTER_TEMPLATE,
  DEMO_DIRECTOR_GRADE_RANK,
  OFFER_APPROVAL,
  OFFER_LETTER_DOCUMENT_TYPE,
  OFFER_LETTER_TEMPLATE,
  OFFER_MESSAGE_KEYS,
  OFFER_WITHDRAWAL_APPROVAL,
  OFFER_WORKFLOW_NAME,
  ROLE_GRANTS,
  WITHDRAWAL_WORKFLOW_NAME,
} from './permissions';
import { APPOINTMENT_BODY, APPOINTMENT_FIELDS, OFFER_BODY, OFFER_FIELDS } from './letter';
import './register';

/*
 * Reference data of offers (WP-16): permissions on the starter roles, the validity and reminder
 * settings, the two approval workflows (as data), document types, the two letter templates (published
 * at once; HR edits them through the template service) and the candidate message templates. All values
 * are invented demo values an administrator edits afterwards. Idempotent.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:offers:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export const DEMO_VALIDITY_DAYS = 7;
export const DEMO_REMINDER_DAYS = [3, 1];

const PDF = 'application/pdf';
const MB = 1024 * 1024;

const messageTemplatesData = [
  {
    key: OFFER_MESSAGE_KEYS.sentEmail,
    name: 'Offer sent',
    channel: 'email',
    subject: 'Your offer for {{openingTitle}}',
    body: 'Dear {{firstName}},\n\nWe are pleased to send you our offer for {{openingTitle}}. Please sign in with your phone number to read it, and to accept, ask for a change or decline:\n\n{{portalLink}}\n\nRegards,\n{{senderName}}\n{{companyName}}',
  },
  {
    key: OFFER_MESSAGE_KEYS.sentSms,
    name: 'Offer sent (SMS)',
    channel: 'sms',
    subject: null,
    body: 'Hi {{firstName}}, your offer for {{openingTitle}} is ready. Sign in with your phone to read and reply: {{portalLink}} - {{companyName}}',
  },
  {
    key: OFFER_MESSAGE_KEYS.reminderEmail,
    name: 'Offer reminder',
    channel: 'email',
    subject: 'Your offer for {{openingTitle}} is still open',
    body: 'Dear {{firstName}},\n\nYour offer for {{openingTitle}} is still waiting for your reply and will close soon. Please open it here: {{portalLink}}\n\nRegards,\n{{senderName}}\n{{companyName}}',
  },
  {
    key: OFFER_MESSAGE_KEYS.reminderSms,
    name: 'Offer reminder (SMS)',
    channel: 'sms',
    subject: null,
    body: 'Hi {{firstName}}, your offer for {{openingTitle}} closes soon. Please reply: {{portalLink}} - {{companyName}}',
  },
] as const;

async function insertTemplate(
  tx: Executor,
  orgId: string,
  t: {
    key: string;
    name: string;
    description: string;
    numberKind: string;
    documentTypeKey: string;
    subject: string;
    bodyHtml: string;
    fields: unknown;
  },
) {
  const id = demoId(`template:${t.key}`);
  await tx
    .insert(documentTemplates)
    .values({
      id,
      orgId,
      key: t.key,
      kind: 'letter',
      name: t.name,
      description: t.description,
      numberKind: t.numberKind,
      documentTypeKey: t.documentTypeKey,
    })
    .onConflictDoNothing();
  const versionId = demoId(`template:${t.key}:v1`);
  const [existing] = await tx
    .select({ id: documentTemplateVersions.id })
    .from(documentTemplateVersions)
    .where(
      and(eq(documentTemplateVersions.orgId, orgId), eq(documentTemplateVersions.id, versionId)),
    );
  if (!existing) {
    await tx.insert(documentTemplateVersions).values({
      id: versionId,
      orgId,
      templateId: id,
      versionNo: 1,
      status: 'published',
      subject: t.subject,
      bodyHtml: t.bodyHtml,
      fields: t.fields as never,
      options: {},
      publishedAt: new Date('2024-04-01T00:00:00+05:30'),
    });
  }
}

export interface OffersSeedSummary {
  permissions: number;
  workflowsAdded: number;
}

export async function seedOffersReference(tx: Executor, orgId: string): Promise<OffersSeedSummary> {
  let permissions = 0;
  for (const [roleKey, list] of Object.entries(ROLE_GRANTS)) {
    const [role] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const permission of list) {
      const inserted = await tx
        .insert(rolePermissions)
        .values({
          id: demoId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
        })
        .onConflictDoNothing()
        .returning({ id: rolePermissions.id });
      permissions += inserted.length;
    }
  }

  await tx
    .insert(offerSettings)
    .values({
      id: demoId('settings'),
      orgId,
      validityDays: DEMO_VALIDITY_DAYS,
      reminderDays: DEMO_REMINDER_DAYS,
    })
    .onConflictDoNothing();

  let workflowsAdded = 0;
  const workflows = [
    {
      entityType: OFFER_APPROVAL,
      name: OFFER_WORKFLOW_NAME,
      steps: [
        { name: 'HR review', approver: { kind: 'role' as const, ref: 'hr_admin' }, slaHours: 48 },
        {
          name: 'Director approval (senior grade)',
          approver: { kind: 'role' as const, ref: 'director' },
          conditions: [{ fact: 'gradeRank', op: 'lte' as const, value: DEMO_DIRECTOR_GRADE_RANK }],
          slaHours: 72,
        },
        {
          name: 'Director approval (outside the grade band)',
          approver: { kind: 'role' as const, ref: 'director' },
          conditions: [{ fact: 'bandException', op: 'eq' as const, value: true }],
          slaHours: 72,
        },
        {
          name: 'Director approval (over the requisition budget)',
          approver: { kind: 'role' as const, ref: 'director' },
          conditions: [{ fact: 'budgetException', op: 'eq' as const, value: true }],
          slaHours: 72,
        },
      ],
      // The same director may pass the steps that apply to one offer; the maker never can.
      allowRepeatApprover: true,
    },
    {
      entityType: OFFER_WITHDRAWAL_APPROVAL,
      name: WITHDRAWAL_WORKFLOW_NAME,
      steps: [
        { name: 'HR review', approver: { kind: 'role' as const, ref: 'hr_admin' }, slaHours: 48 },
        {
          name: 'Director approval',
          approver: { kind: 'role' as const, ref: 'director' },
          slaHours: 72,
        },
      ],
      allowRepeatApprover: false,
    },
  ];
  for (const workflow of workflows) {
    const [existing] = await tx
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(
        and(
          eq(approvalWorkflows.orgId, orgId),
          eq(approvalWorkflows.entityType, workflow.entityType),
          eq(approvalWorkflows.name, workflow.name),
        ),
      );
    if (existing) continue;
    await insertWorkflowVersion(
      tx,
      orgId,
      {
        entityType: workflow.entityType,
        name: workflow.name,
        effectiveFrom: new Date('2024-05-01T00:00:00+05:30'),
        fallbackRoleKey: 'hr_admin',
        allowRepeatApprover: workflow.allowRepeatApprover,
        steps: workflow.steps,
      },
      { id: demoId(`workflow:${workflow.entityType}:v1`) },
    );
    workflowsAdded += 1;
  }

  for (const type of [
    { key: OFFER_LETTER_DOCUMENT_TYPE, name: 'Offer letter (issued)' },
    { key: APPOINTMENT_LETTER_DOCUMENT_TYPE, name: 'Appointment letter (issued)' },
  ]) {
    await tx
      .insert(documentTypes)
      .values({
        id: demoId(`document-type:${type.key}`),
        orgId,
        key: type.key,
        name: type.name,
        allowedMediaTypes: [PDF],
        maxSizeBytes: 5 * MB,
        retentionDays: 2920,
        sensitive: true,
        // The letter holds the pay: through the platform's document routes only people who may reveal pay read it.
        readPermission: 'sensitive.salary.reveal',
      })
      .onConflictDoNothing();
  }

  await tx
    .insert(sequenceFormats)
    .values({
      id: demoId('sequence-format:appointment_letter'),
      orgId,
      legalEntityId: null,
      kind: 'appointment_letter',
      template: 'APT/{ENTITY}/{FY_SHORT}/{SEQ:4}',
      reset: 'yearly',
      yearStartMonth: 4,
    })
    .onConflictDoNothing();

  await insertTemplate(tx, orgId, {
    key: OFFER_LETTER_TEMPLATE,
    name: 'Offer letter (with salary annexure)',
    description:
      'The offer of employment sent to a selected candidate, with the pay breakdown as an annexure.',
    numberKind: 'offer',
    documentTypeKey: OFFER_LETTER_DOCUMENT_TYPE,
    subject: 'Offer of employment: {{positionTitle}}',
    bodyHtml: OFFER_BODY,
    fields: OFFER_FIELDS,
  });
  await insertTemplate(tx, orgId, {
    key: APPOINTMENT_LETTER_TEMPLATE,
    name: 'Appointment letter (with salary annexure)',
    description:
      'The appointment letter issued when a person joins, with the pay breakdown as an annexure.',
    numberKind: 'appointment_letter',
    documentTypeKey: APPOINTMENT_LETTER_DOCUMENT_TYPE,
    subject: 'Appointment: {{positionTitle}}',
    bodyHtml: APPOINTMENT_BODY,
    fields: APPOINTMENT_FIELDS,
  });

  for (const t of messageTemplatesData) {
    await tx
      .insert(messageTemplates)
      .values({
        id: demoId(`message-template:${t.key}`),
        orgId,
        key: t.key,
        name: t.name,
        channel: t.channel,
        purpose: 'status_update',
        subject: t.subject,
        body: t.body,
      })
      .onConflictDoNothing();
  }
  return { permissions, workflowsAdded };
}

export async function seedOffers(db: Database, orgId: string): Promise<OffersSeedSummary> {
  return db.transaction((tx) => seedOffersReference(tx, orgId));
}
