import { documentTemplates, documentTemplateVersions } from '@solarhr/db';
import { documentTypeOnce, systemActor, withScope, type ReferenceContext } from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { STATEMENT_DOCUMENT_TYPE } from './constants';
import { STATEMENT_TEMPLATE } from './permissions';

/*
 * The statement's document type and its template (demo wording, published so statements are made). The
 * template declares exactly the fields its wording uses; each is about the one person the statement is for.
 * Each item is applied once per organisation.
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
  field('schemeName', 'Scheme'),
  field('serial', 'Cycle reference'),
  field('period', 'Period'),
  field('rule', 'The rule, in words'),
  field('working', 'The working'),
  field('amount', 'Amount'),
  field('paidOn', 'Paid on'),
];

const SUBJECT = 'Your incentive statement {{serial}}';
const BODY = `
<p class="subject">Incentive statement</p>
<p>Dear {{employeeName}} ({{employeeCode}}),</p>
<p>This is how your incentive under <strong>{{schemeName}}</strong> for {{period}} (cycle {{serial}}) was worked out.</p>
<p><strong>The rule.</strong> {{rule}}</p>
<p><strong>The working.</strong> {{working}}</p>
<p><strong>Amount: {{amount}}</strong>, paid with your salary on {{paidOn}}. Tax is worked out in payroll and shown on your payslip.</p>
<p>For Human Resources</p>`;

export async function statementTemplateReference(ctx: ReferenceContext): Promise<void> {
  const { db, orgId } = ctx;
  await documentTypeOnce(
    ctx,
    `incentives:document-type:${STATEMENT_DOCUMENT_TYPE}`,
    STATEMENT_DOCUMENT_TYPE,
    () =>
      withScope(db, systemActor(orgId), (s) =>
        upsertDocumentType(s, {
          key: STATEMENT_DOCUMENT_TYPE,
          name: 'Incentive statement',
          allowedMediaTypes: ['application/pdf'],
          maxSizeBytes: 5 * 1024 * 1024,
          sensitive: true,
        }),
      ),
  );
  await ctx.once(`incentives:template:${STATEMENT_TEMPLATE}`, async () => {
    const templateId = ctx.id(`incentives:template:${STATEMENT_TEMPLATE}`);
    const inserted = await db
      .insert(documentTemplates)
      .values({
        id: templateId,
        orgId,
        key: STATEMENT_TEMPLATE,
        kind: 'letter',
        name: 'Incentive statement',
        description: ctx.demo ? 'Incentive statement (demo wording).' : 'Incentive statement.',
        numberKind: 'hr_letter',
        documentTypeKey: STATEMENT_DOCUMENT_TYPE,
      })
      .onConflictDoNothing()
      .returning({ id: documentTemplates.id });
    if (inserted.length === 0) return false;
    await db.insert(documentTemplateVersions).values({
      id: ctx.id(`incentives:template:${STATEMENT_TEMPLATE}:v1`),
      orgId,
      templateId,
      versionNo: 1,
      status: 'published',
      subject: SUBJECT,
      bodyHtml: BODY,
      fields: FIELDS.filter((f) => `${SUBJECT}${BODY}`.includes(`{{${f.key}}}`)),
      options: {},
      publishedAt: new Date('2024-04-01T00:00:00+05:30'),
    });
    return true;
  });
}
