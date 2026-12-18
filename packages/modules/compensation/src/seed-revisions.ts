import { createHash } from 'node:crypto';
import { documentTemplates, documentTemplateVersions, type Database } from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { REVISION_LETTER_DOCUMENT_TYPE, REVISION_LETTER_TEMPLATE } from './permissions';

/*
 * The revision letter's document type and a demo template, published so the demo makes letters.
 * The template declares exactly the fields its wording uses; every one is about the one person the
 * letter is for. Idempotent.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:revisions:${name}`).digest('hex');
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

export async function seedRevisionLetter(db: Database, orgId: string): Promise<void> {
  await withScope(db, systemActor(orgId), (s) =>
    upsertDocumentType(s, {
      key: REVISION_LETTER_DOCUMENT_TYPE,
      name: 'Pay revision letter',
      allowedMediaTypes: ['application/pdf'],
      maxSizeBytes: 5 * 1024 * 1024,
      sensitive: true,
    }),
  );
  const templateId = demoId(`template:${REVISION_LETTER_TEMPLATE}`);
  const inserted = await db
    .insert(documentTemplates)
    .values({
      id: templateId,
      orgId,
      key: REVISION_LETTER_TEMPLATE,
      kind: 'letter',
      name: 'Pay revision letter',
      description: 'Pay revision letter (demo wording).',
      numberKind: 'hr_letter',
      documentTypeKey: REVISION_LETTER_DOCUMENT_TYPE,
    })
    .onConflictDoNothing()
    .returning({ id: documentTemplates.id });
  if (inserted.length === 0) return;
  await db.insert(documentTemplateVersions).values({
    id: demoId(`template:${REVISION_LETTER_TEMPLATE}:v1`),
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
}
