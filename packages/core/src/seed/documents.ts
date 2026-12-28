import { and, eq, sql } from '@solarhr/db/orm';
import {
  documentTemplates,
  documentTemplateVersions,
  documentTypes,
  sequenceFormats,
  type Database,
} from '@solarhr/db';
import { defineTemplateKey, type ReferenceContext } from '../reference/index';
import { grantOnce, workflowOnce } from '../reference/items';
import { TEMPLATE_APPROVAL_ENTITY } from '../templates/service';
import type { MergeField } from '../templates/fields';

/*
 * WP-04 reference data: permissions on the starter roles, document types, two built-in letter
 * templates, a publishing workflow and a letter-number format, each applied once per organisation.
 * Retention periods and lead times are starting values an administrator changes.
 * In the demo the templates are recorded as made by the invented HR executive; on a real site by
 * no one (the system).
 */

const documentReader = ['documents.document.read'];

const rolePermissionAdditions: Record<string, (string | [string, 'team' | 'self'])[]> = {
  admin: ['documents.*', 'templates.*', 'esign.*'],
  hr_admin: [
    'documents.document.read',
    'documents.document.upload',
    'documents.document.delete',
    'documents.sensitive.read',
    'documents.type.manage',
    'documents.consent.record',
    'documents.correction.manage',
    'documents.retention.purge',
    'documents.expiry.alert',
    'templates.template.read',
    'templates.template.manage',
    'templates.document.generate',
    'templates.field.reveal',
    'esign.request.create',
    'esign.request.read',
    'esign.request.manage',
  ],
  hr_executive: [
    'documents.document.read',
    'documents.document.upload',
    'documents.sensitive.read',
    'documents.consent.record',
    'templates.template.read',
    'templates.template.manage',
    'templates.document.generate',
    'templates.field.reveal',
    'esign.request.create',
  ],
  payroll: documentReader,
  director: ['documents.document.read', 'templates.template.read'],
  employee: [
    ['documents.document.read', 'self'],
    ['documents.document.upload', 'self'],
    ['documents.sensitive.read', 'self'],
  ],
  candidate: [
    ['documents.document.read', 'self'],
    ['documents.document.upload', 'self'],
    ['documents.sensitive.read', 'self'],
  ],
};

const PDF = 'application/pdf';
const IMAGES = ['image/png', 'image/jpeg'];
const MB = 1024 * 1024;

const types = [
  {
    key: 'identity_proof',
    name: 'Identity proof',
    allowedMediaTypes: [PDF, ...IMAGES],
    maxSizeBytes: 5 * MB,
    sensitive: true,
    consentRequired: true,
    consentPurpose: 'Verify identity for employment and statutory registration',
    consentTextVersion: 'v1',
    retentionDays: 2920,
  },
  {
    key: 'education_certificate',
    name: 'Education certificate',
    allowedMediaTypes: [PDF, ...IMAGES],
    maxSizeBytes: 5 * MB,
    retentionDays: 2920,
  },
  {
    key: 'professional_licence',
    name: 'Professional licence',
    allowedMediaTypes: [PDF, ...IMAGES],
    maxSizeBytes: 5 * MB,
    expires: true,
    reminderLeadDays: [60, 30, 7],
    retentionDays: 2920,
  },
  {
    key: 'offer_letter',
    name: 'Offer letter',
    allowedMediaTypes: [PDF],
    maxSizeBytes: 5 * MB,
    retentionDays: 2920,
  },
  {
    key: 'hr_letter',
    name: 'HR letter',
    allowedMediaTypes: [PDF],
    maxSizeBytes: 5 * MB,
    retentionDays: 2920,
  },
  {
    key: 'signed_policy',
    name: 'Signed policy',
    allowedMediaTypes: [PDF],
    maxSizeBytes: 5 * MB,
    retentionDays: 2920,
  },
  {
    // A legal entity's logo and letterhead, proposed and approved on the company screen.
    key: 'company_branding',
    name: 'Company logo and letterhead',
    allowedMediaTypes: IMAGES,
    maxSizeBytes: 2 * MB,
    retentionDays: 2920,
  },
] as const;

const offerFields: MergeField[] = [
  { key: 'candidateName', label: 'Candidate name', type: 'text', required: true, sensitive: false },
  { key: 'designation', label: 'Designation', type: 'text', required: true, sensitive: false },
  { key: 'department', label: 'Department', type: 'text', required: true, sensitive: false },
  { key: 'reportingTo', label: 'Reporting to', type: 'text', required: true, sensitive: false },
  { key: 'workLocation', label: 'Place of work', type: 'text', required: true, sensitive: false },
  {
    key: 'joiningDate',
    label: 'Date of joining',
    type: 'date',
    format: 'd MMMM yyyy',
    required: true,
    sensitive: false,
  },
  {
    key: 'annualCtc',
    label: 'Annual cost to company',
    type: 'money',
    required: true,
    sensitive: true,
  },
  {
    key: 'probationMonths',
    label: 'Probation (months)',
    type: 'integer',
    required: true,
    sensitive: false,
  },
  {
    key: 'acceptBy',
    label: 'Accept by',
    type: 'date',
    format: 'd MMMM yyyy',
    required: true,
    sensitive: false,
  },
  { key: 'signatoryName', label: 'Signatory name', type: 'text', required: true, sensitive: false },
  {
    key: 'signatoryTitle',
    label: 'Signatory title',
    type: 'text',
    required: true,
    sensitive: false,
  },
];

const offerBody = `
<p class="subject">Offer of employment: {{designation}}</p>
<p>Dear {{candidateName}},</p>
<p>We are pleased to offer you the position of <strong>{{designation}}</strong> in the {{department}} department of {{@entityName}}. This letter sets out the main terms of the offer.</p>
<table class="keep-together">
<tbody>
<tr><th>Designation</th><td>{{designation}}</td></tr>
<tr><th>Department</th><td>{{department}}</td></tr>
<tr><th>Reporting to</th><td>{{reportingTo}}</td></tr>
<tr><th>Place of work</th><td>{{workLocation}}</td></tr>
<tr><th>Date of joining</th><td>{{joiningDate}}</td></tr>
<tr><th>Annual cost to company</th><td class="amount">{{annualCtc}}</td></tr>
<tr><th>Probation</th><td>{{probationMonths}} months</td></tr>
</tbody>
</table>
<p>The detailed salary structure, benefits and policies will be shared with your appointment letter. This offer is subject to satisfactory verification of the documents you submit and of your background.</p>
<p>Please confirm your acceptance by signing this letter on or before <strong>{{acceptBy}}</strong>. We look forward to welcoming you to the team.</p>
<div class="signature-area keep-together">
<p>Yours sincerely,</p>
<p class="muted">for {{@entityName}}</p>
<div class="signature-line"><strong>{{signatoryName}}</strong><br>{{signatoryTitle}}</div>
</div>
`.trim();

const letterFields: MergeField[] = [
  { key: 'recipientName', label: 'Recipient name', type: 'text', required: true, sensitive: false },
  {
    key: 'subjectLine',
    label: 'Subject',
    type: 'text',
    required: true,
    sensitive: false,
    maxLength: 150,
  },
  { key: 'letterBody', label: 'Letter text', type: 'multiline', required: true, sensitive: false },
  { key: 'signatoryName', label: 'Signatory name', type: 'text', required: true, sensitive: false },
  {
    key: 'signatoryTitle',
    label: 'Signatory title',
    type: 'text',
    required: true,
    sensitive: false,
  },
];

const letterBody = `
<p class="subject">{{subjectLine}}</p>
<p>Dear {{recipientName}},</p>
<p>{{letterBody}}</p>
<div class="signature-area keep-together">
<p>Yours sincerely,</p>
<div class="signature-line"><strong>{{signatoryName}}</strong><br>{{signatoryTitle}}</div>
</div>
`.trim();

export async function documentsReference(ctx: ReferenceContext): Promise<void> {
  const { orgId } = ctx;
  await grantOnce(ctx, 'core', rolePermissionAdditions, '');

  for (const type of types) {
    await ctx.once(`core:document-type:${type.key}`, async () => {
      const inserted = await ctx.db
        .insert(documentTypes)
        .values({
          id: ctx.id(`document-type:${type.key}`),
          orgId,
          key: type.key,
          name: type.name,
          allowedMediaTypes: [...type.allowedMediaTypes],
          maxSizeBytes: type.maxSizeBytes,
          expires: 'expires' in type ? type.expires : false,
          reminderLeadDays: 'reminderLeadDays' in type ? [...type.reminderLeadDays] : [],
          retentionDays: type.retentionDays,
          sensitive: 'sensitive' in type ? type.sensitive : false,
          consentRequired: 'consentRequired' in type ? type.consentRequired : false,
          consentPurpose: 'consentPurpose' in type ? type.consentPurpose : null,
          consentTextVersion: 'consentTextVersion' in type ? type.consentTextVersion : null,
          shipped: true,
        })
        .onConflictDoNothing()
        .returning({ id: documentTypes.id });
      return inserted.length > 0;
    });
  }

  // A site that already has its reference data (applied before the product's own types were marked)
  // marks them here, once: every type a module's reference data created, named in the ledger as
  // `<module>:document-type:<key>`. A type an administrator added is not in the ledger.
  await ctx.once('core:change:0001-mark-product-document-types', async () => {
    await ctx.db.execute(
      sql`update document_types set shipped = true
          where org_id = ${orgId} and not shipped
            and key in (select regexp_replace(l.key, '^[a-z-]+:document-type:', '')
                        from reference_ledger l
                        where l.org_id = ${orgId} and l.key ~ '^[a-z-]+:document-type:')`,
    );
    return true;
  });

  await ctx.once('core:sequence-format:hr_letter', async () => {
    const inserted = await ctx.db
      .insert(sequenceFormats)
      .values({
        id: ctx.id('sequence-format:hr_letter'),
        orgId,
        legalEntityId: null,
        kind: 'hr_letter',
        template: 'HRL/{ENTITY}/{FY_SHORT}/{SEQ:4}',
        reset: 'yearly',
        yearStartMonth: 4,
      })
      .onConflictDoNothing()
      .returning({ id: sequenceFormats.id });
    return inserted.length > 0;
  });

  const maker = ctx.demo ? ctx.id('user:hrexec') : null;
  const templates = [
    {
      seedName: 'template:offer_letter',
      key: defineTemplateKey('document', 'offer_letter'),
      name: 'Offer letter',
      description: 'Offer of employment to a selected candidate.',
      numberKind: 'offer',
      documentTypeKey: 'offer_letter',
      subject: 'Offer of employment: {{designation}}',
      bodyHtml: offerBody,
      fields: offerFields,
      // The offer letter starts as a draft so it can be published through approval.
      status: 'draft' as const,
    },
    {
      seedName: 'template:hr_letter',
      key: defineTemplateKey('document', 'hr_letter'),
      name: 'HR letter',
      description: 'A plain letter from HR on the company letterhead.',
      numberKind: 'hr_letter',
      documentTypeKey: 'hr_letter',
      subject: '{{subjectLine}}',
      bodyHtml: letterBody,
      fields: letterFields,
      status: 'published' as const,
    },
  ];
  for (const template of templates) {
    await ctx.once(`core:template:${template.key}`, async () => {
      const inserted = await ctx.db
        .insert(documentTemplates)
        .values({
          id: ctx.id(template.seedName),
          orgId,
          key: template.key,
          kind: 'letter',
          name: template.name,
          description: template.description,
          numberKind: template.numberKind,
          documentTypeKey: template.documentTypeKey,
          createdBy: maker,
          updatedBy: maker,
        })
        .onConflictDoNothing()
        .returning({ id: documentTemplates.id });
      // The key is already held by a template of the organisation's own: adopt it, add nothing.
      if (inserted.length === 0 && !(await ownsTemplate(ctx.db, ctx.id(template.seedName))))
        return false;
      const versionId = ctx.id(`${template.seedName}:v1`);
      const [existing] = await ctx.db
        .select({ id: documentTemplateVersions.id })
        .from(documentTemplateVersions)
        .where(
          and(
            eq(documentTemplateVersions.orgId, orgId),
            eq(documentTemplateVersions.id, versionId),
          ),
        );
      if (existing) return inserted.length > 0;
      await ctx.db.insert(documentTemplateVersions).values({
        id: versionId,
        orgId,
        templateId: ctx.id(template.seedName),
        versionNo: 1,
        status: template.status,
        subject: template.subject,
        bodyHtml: template.bodyHtml,
        fields: template.fields,
        options: {},
        publishedAt: template.status === 'published' ? new Date('2024-04-01T00:00:00+05:30') : null,
        createdBy: maker,
        updatedBy: maker,
      });
      return true;
    });
  }

  await workflowOnce(ctx, 'core', 'workflow:templates.template_version:v1', {
    entityType: TEMPLATE_APPROVAL_ENTITY,
    name: 'Template publishing (demo)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'hr_admin',
    steps: [
      { name: 'HR administrator', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 },
    ],
  });
}

/** True when the template row with this id exists (the one this reference data made). */
async function ownsTemplate(db: Database, id: string): Promise<boolean> {
  const [row] = await db
    .select({ id: documentTemplates.id })
    .from(documentTemplates)
    .where(eq(documentTemplates.id, id));
  return Boolean(row);
}
