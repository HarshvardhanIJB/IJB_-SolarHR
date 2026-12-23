import { documentTemplates, documentTemplateVersions } from '@solarhr/db';
import {
  documentTypeOnce,
  defineReferenceData,
  grantOnce,
  systemActor,
  withScope,
  workflowOnce,
  type ReferenceContext,
} from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { LETTER_DOCUMENT_TYPE, LETTER_TEMPLATES, MOVE_ENTITY, ROLE_GRANTS } from './permissions';
import { registerMovementsModule } from './register';

/*
 * Movements' reference data, applied once per organisation: grants on the starter roles, the
 * approval route (as data), the letter document type and a starting letter template for each kind
 * of move, published so letters can be made at once (an administrator edits the wording). In the
 * demo the templates are described as demo wording.
 */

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

/** Returns how many role permissions and letter templates were added. */
export async function applyMovementsReference(
  ctx: ReferenceContext,
): Promise<{ permissions: number; templates: number }> {
  const summary = { permissions: 0, templates: 0 };
  summary.permissions = await grantOnce(ctx, 'movements', ROLE_GRANTS);

  await workflowOnce(ctx, 'movements', `movements:workflow:${MOVE_ENTITY}:v1`, {
    entityType: MOVE_ENTITY,
    name: 'Transfer, promotion or redesignation',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'admin',
    steps: [{ name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 }],
  });

  await documentTypeOnce(
    ctx,
    `movements:document-type:${LETTER_DOCUMENT_TYPE}`,
    LETTER_DOCUMENT_TYPE,
    () =>
      withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
        await upsertDocumentType(s, {
          key: LETTER_DOCUMENT_TYPE,
          name: 'Movement letter',
          allowedMediaTypes: ['application/pdf'],
          maxSizeBytes: 5 * 1024 * 1024,
          sensitive: false,
        });
      }),
  );

  for (const [kind, letter] of Object.entries(LETTERS) as [
    keyof typeof LETTERS,
    (typeof LETTERS)[keyof typeof LETTERS],
  ][]) {
    const key = LETTER_TEMPLATES[kind];
    await ctx.once(`movements:template:${key}`, async () => {
      const templateId = ctx.id(`movements:template:${key}`);
      const inserted = await ctx.db
        .insert(documentTemplates)
        .values({
          id: templateId,
          orgId: ctx.orgId,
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
        id: ctx.id(`movements:template:${key}:v1`),
        orgId: ctx.orgId,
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
      return true;
    });
  }
  return summary;
}

export const reference = defineReferenceData({
  module: 'movements',
  register: registerMovementsModule,
  apply: async (ctx) => {
    await applyMovementsReference(ctx);
  },
});
