import { createHash } from 'node:crypto';
import { documentTemplates, documentTemplateVersions, type Database } from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { STATEMENT_DOCUMENT_TYPE, STATEMENT_TEMPLATE } from './constants';

/*
 * The statement's document type and its template (demo wording, published so statements are made). The
 * template declares exactly the fields its wording uses; each is about the one person the statement is for.
 * Idempotent.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:incentives:${name}`).digest('hex');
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

export async function seedStatementTemplate(db: Database, orgId: string): Promise<void> {
  await withScope(db, systemActor(orgId), (s) =>
    upsertDocumentType(s, {
      key: STATEMENT_DOCUMENT_TYPE,
      name: 'Incentive statement',
      allowedMediaTypes: ['application/pdf'],
      maxSizeBytes: 5 * 1024 * 1024,
      sensitive: true,
    }),
  );
  const templateId = demoId(`template:${STATEMENT_TEMPLATE}`);
  const inserted = await db
    .insert(documentTemplates)
    .values({
      id: templateId,
      orgId,
      key: STATEMENT_TEMPLATE,
      kind: 'letter',
      name: 'Incentive statement',
      description: 'Incentive statement (demo wording).',
      numberKind: 'hr_letter',
      documentTypeKey: STATEMENT_DOCUMENT_TYPE,
    })
    .onConflictDoNothing()
    .returning({ id: documentTemplates.id });
  if (inserted.length === 0) return;
  await db.insert(documentTemplateVersions).values({
    id: demoId(`template:${STATEMENT_TEMPLATE}:v1`),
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
