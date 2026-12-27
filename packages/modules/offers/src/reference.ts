import { and, eq } from '@solarhr/db/orm';
import {
  documentTemplates,
  documentTemplateVersions,
  documentTypes,
  messageTemplates,
  sequenceFormats,
  type Database,
} from '@solarhr/db';
import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import {
  APPOINTMENT_LETTER_DOCUMENT_TYPE,
  APPOINTMENT_LETTER_TEMPLATE,
  DEMO_DIRECTOR_GRADE_RANK,
  EXTENSION_WORKFLOW_NAME,
  OFFER_APPROVAL,
  OFFER_EXTENSION_APPROVAL,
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
 * Reference data of offers (WP-16), applied once per organisation: permissions on the starter
 * roles, the two approval workflows (as data; a real site gets them without the demo's grade rank
 * conditions), the two issued-letter document types, the appointment letter number format, the
 * two letter templates (published at once; HR edits them through the template service) and the
 * candidate message templates. The validity and reminder settings are the company's policy: the
 * demo seed adds invented ones (seed.ts); without a row offers have no default validity and no
 * reminders until an administrator sets them.
 */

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
  {
    key: OFFER_MESSAGE_KEYS.extendedEmail,
    name: 'Offer date changed',
    channel: 'email',
    subject: 'A new date to accept your offer for {{openingTitle}}',
    body: 'Dear {{firstName}},\n\nThe date to accept your offer for {{openingTitle}} has changed. The letter has been issued again with the new date, and the earlier signing link is replaced. Please open your offer to read the new letter and sign it: {{portalLink}}\n\nRegards,\n{{senderName}}\n{{companyName}}',
  },
  {
    key: OFFER_MESSAGE_KEYS.extendedSms,
    name: 'Offer date changed (SMS)',
    channel: 'sms',
    subject: null,
    body: 'Hi {{firstName}}, the date to accept your offer for {{openingTitle}} has changed; the earlier signing link is replaced. Open your offer: {{portalLink}} - {{companyName}}',
  },
] as const;

const letterTemplates = [
  {
    key: OFFER_LETTER_TEMPLATE,
    name: 'Offer letter (with salary annexure)',
    description:
      'The offer of employment sent to a selected candidate, with the pay breakdown as an annexure.',
    numberKind: 'offer',
    documentTypeKey: OFFER_LETTER_DOCUMENT_TYPE,
    subject: 'Offer of employment: {{positionTitle}}',
    bodyHtml: OFFER_BODY,
    fields: OFFER_FIELDS as unknown,
  },
  {
    key: APPOINTMENT_LETTER_TEMPLATE,
    name: 'Appointment letter (with salary annexure)',
    description:
      'The appointment letter issued when a person joins, with the pay breakdown as an annexure.',
    numberKind: 'appointment_letter',
    documentTypeKey: APPOINTMENT_LETTER_DOCUMENT_TYPE,
    subject: 'Appointment: {{positionTitle}}',
    bodyHtml: APPOINTMENT_BODY,
    fields: APPOINTMENT_FIELDS as unknown,
  },
];

async function letterTemplateOnce(ctx: ReferenceContext, t: (typeof letterTemplates)[number]) {
  await ctx.once(`offers:template:${t.key}`, async () => {
    const id = ctx.id(`offers:template:${t.key}`);
    const inserted = await ctx.db
      .insert(documentTemplates)
      .values({
        id,
        orgId: ctx.orgId,
        key: t.key,
        kind: 'letter',
        name: t.name,
        description: t.description,
        numberKind: t.numberKind,
        documentTypeKey: t.documentTypeKey,
      })
      .onConflictDoNothing()
      .returning({ id: documentTemplates.id });
    // The key is already held by a template of the organisation's own: adopt it, add nothing.
    if (inserted.length === 0 && !(await ownsTemplate(ctx.db, id))) return false;
    const versionId = ctx.id(`offers:template:${t.key}:v1`);
    const [existing] = await ctx.db
      .select({ id: documentTemplateVersions.id })
      .from(documentTemplateVersions)
      .where(
        and(
          eq(documentTemplateVersions.orgId, ctx.orgId),
          eq(documentTemplateVersions.id, versionId),
        ),
      );
    if (existing) return inserted.length > 0;
    await ctx.db.insert(documentTemplateVersions).values({
      id: versionId,
      orgId: ctx.orgId,
      templateId: id,
      versionNo: 1,
      status: 'published',
      subject: t.subject,
      bodyHtml: t.bodyHtml,
      fields: t.fields as never,
      options: {},
      publishedAt: new Date('2024-04-01T00:00:00+05:30'),
    });
    return true;
  });
}

/** Returns how many role permissions were added. */
export async function applyOffersReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'offers', ROLE_GRANTS);

  const workflows = [
    {
      entityType: OFFER_APPROVAL,
      // Without the demo's conditions every director step applies, so the name says no more.
      name: ctx.demo ? OFFER_WORKFLOW_NAME : 'Offer approval',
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
    {
      // A longer validity goes to the people the offer went to: HR, and a director when the
      // offer itself needed one (a yes/no fact of the request, so it holds on a real site too).
      entityType: OFFER_EXTENSION_APPROVAL,
      name: EXTENSION_WORKFLOW_NAME,
      steps: [
        { name: 'HR review', approver: { kind: 'role' as const, ref: 'hr_admin' }, slaHours: 48 },
        {
          name: 'Director approval (the offer had one)',
          approver: { kind: 'role' as const, ref: 'director' },
          conditions: [{ fact: 'directorApprovedOffer', op: 'eq' as const, value: true }],
          slaHours: 72,
        },
      ],
      allowRepeatApprover: false,
    },
  ];
  for (const workflow of workflows) {
    await workflowOnce(ctx, 'offers', `offers:workflow:${workflow.entityType}:v1`, {
      entityType: workflow.entityType,
      name: workflow.name,
      effectiveFrom: new Date('2024-05-01T00:00:00+05:30'),
      fallbackRoleKey: 'hr_admin',
      allowRepeatApprover: workflow.allowRepeatApprover,
      steps: workflow.steps,
    });
  }

  for (const type of [
    { key: OFFER_LETTER_DOCUMENT_TYPE, name: 'Offer letter (issued)' },
    { key: APPOINTMENT_LETTER_DOCUMENT_TYPE, name: 'Appointment letter (issued)' },
  ]) {
    await ctx.once(`offers:document-type:${type.key}`, async () => {
      const inserted = await ctx.db
        .insert(documentTypes)
        .values({
          shipped: true,
          id: ctx.id(`offers:document-type:${type.key}`),
          orgId: ctx.orgId,
          key: type.key,
          name: type.name,
          allowedMediaTypes: [PDF],
          maxSizeBytes: 5 * MB,
          retentionDays: 2920,
          sensitive: true,
          // The letter holds the pay: through the platform's document routes only people who may reveal pay read it.
          readPermission: 'sensitive.salary.reveal',
        })
        .onConflictDoNothing()
        .returning({ id: documentTypes.id });
      return inserted.length > 0;
    });
  }

  await ctx.once('offers:sequence-format:appointment_letter', async () => {
    const inserted = await ctx.db
      .insert(sequenceFormats)
      .values({
        id: ctx.id('offers:sequence-format:appointment_letter'),
        orgId: ctx.orgId,
        legalEntityId: null,
        kind: 'appointment_letter',
        template: 'APT/{ENTITY}/{FY_SHORT}/{SEQ:4}',
        reset: 'yearly',
        yearStartMonth: 4,
      })
      .onConflictDoNothing()
      .returning({ id: sequenceFormats.id });
    return inserted.length > 0;
  });

  for (const t of letterTemplates) await letterTemplateOnce(ctx, t);

  for (const t of messageTemplatesData) {
    await ctx.once(`offers:message-template:${t.key}`, async () => {
      const inserted = await ctx.db
        .insert(messageTemplates)
        .values({
          id: ctx.id(`offers:message-template:${t.key}`),
          orgId: ctx.orgId,
          key: t.key,
          name: t.name,
          channel: t.channel,
          purpose: 'status_update',
          subject: t.subject,
          body: t.body,
        })
        .onConflictDoNothing()
        .returning({ id: messageTemplates.id });
      return inserted.length > 0;
    });
  }
  return permissions;
}

export const reference = defineReferenceData({
  module: 'offers',
  apply: async (ctx) => {
    await applyOffersReference(ctx);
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
