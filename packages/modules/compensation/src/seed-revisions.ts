import { documentTemplates, documentTemplateVersions } from '@solarhr/db';
import { documentTypeOnce, systemActor, withScope, type ReferenceContext } from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { REVISION_LETTER_DOCUMENT_TYPE, REVISION_LETTER_TEMPLATE } from './permissions';

/*
 * Reference data (applied by ./reference.ts): the revision letter's document type and a starting
 * template, published so letters can be made from the first approved revision. The template
 * declares exactly the fields its wording uses; every one is about the one person the letter is
 * for. Each item is applied once per organisation.
 */

/** Row ids: the demo's are the seed's old `solarhr-demo:revisions:<name>` ids. */
const rid = (ctx: ReferenceContext, name: string) => ctx.id(`revisions:${name}`);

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
  field('title', 'Title'),
  field('effectiveDate', 'Effective date'),
  field('reasonWords', 'Reason, in words'),
  field('previousAnnual', 'Annual pay before'),
  field('newAnnual', 'Annual pay after'),
  field('newMonthly', 'Monthly pay after'),
];

const SUBJECT = 'Your pay from {{effectiveDate}}';
const BODY = `
<p class="subject">Revision of pay</p>
<p>Dear {{employeeName}} ({{employeeCode}}),</p>
<p>Following a {{reasonWords}}, your annual pay as {{title}} changes from <strong>{{previousAnnual}}</strong> to <strong>{{newAnnual}}</strong> (<strong>{{newMonthly}}</strong> a month on average) with effect from <strong>{{effectiveDate}}</strong>.</p>
<p>If the date is earlier than the month in which this letter is issued, the difference for the months already paid is paid to you as arrears with your salary, shown on your payslip.</p>
<p>All other terms of your employment stay as they are. Please sign to acknowledge that you have received this letter.</p>
<p>For Human Resources</p>`;

export async function revisionLetterReference(ctx: ReferenceContext): Promise<void> {
  const { db, orgId } = ctx;
  await documentTypeOnce(
    ctx,
    `compensation:document-type:${REVISION_LETTER_DOCUMENT_TYPE}`,
    REVISION_LETTER_DOCUMENT_TYPE,
    () =>
      withScope(db, systemActor(orgId), async (s) => {
        await upsertDocumentType(s, {
          key: REVISION_LETTER_DOCUMENT_TYPE,
          name: 'Pay revision letter',
          allowedMediaTypes: ['application/pdf'],
          maxSizeBytes: 5 * 1024 * 1024,
          sensitive: true,
        });
      }),
  );
  await ctx.once(`compensation:template:${REVISION_LETTER_TEMPLATE}`, async () => {
    const templateId = rid(ctx, `template:${REVISION_LETTER_TEMPLATE}`);
    const inserted = await db
      .insert(documentTemplates)
      .values({
        id: templateId,
        orgId,
        key: REVISION_LETTER_TEMPLATE,
        kind: 'letter',
        name: 'Pay revision letter',
        description: ctx.demo ? 'Pay revision letter (demo wording).' : 'Pay revision letter.',
        numberKind: 'hr_letter',
        documentTypeKey: REVISION_LETTER_DOCUMENT_TYPE,
      })
      .onConflictDoNothing()
      .returning({ id: documentTemplates.id });
    if (inserted.length === 0) return false;
    await db.insert(documentTemplateVersions).values({
      id: rid(ctx, `template:${REVISION_LETTER_TEMPLATE}:v1`),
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
