import { and, eq } from '@solarhr/db/orm';
import {
  documentTemplates,
  documentTemplateVersions,
  documentTypes,
  learningCertificationTypes,
  learningSettings,
  learningSkills,
  learningTrainings,
} from '@solarhr/db';
import {
  defineReferenceData,
  documentTypeOnce,
  grantOnce,
  type ReferenceContext,
} from '@solarhr/core';
import {
  CERTIFICATE_DOCUMENT_TYPE,
  MATERIAL_DOCUMENT_TYPE,
  PASS_DOCUMENT_TYPE,
  PASS_TEMPLATE_KEY,
} from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerLearningModule } from './register';

/*
 * Learning's reference data (WP-52), applied once per organisation: grants on the starter roles,
 * the reminder days, the document types, the certificate's wording (a draft on a real site) and a
 * starting catalogue the company edits. No rule is shipped: who must take what is company policy,
 * and a rule starts assigning the moment it exists. Invented people and their records are the demo
 * story's.
 */

const MB = 1024 * 1024;

export const STARTING_SETTINGS = {
  certReminderDays: [60, 30, 7],
  dueSoonDays: 14,
  renewalLeadDays: 30,
  overdueRepeatDays: 7,
  creditMonths: 12,
  skillLevels: ['Learning', 'Working', 'Independent', 'Expert'],
};

export const STARTING_SKILLS = [
  { key: 'pv-install', name: 'PV module installation', category: 'Site' },
  { key: 'inverter', name: 'Inverter commissioning', category: 'Site' },
  { key: 'electrical-testing', name: 'Electrical testing', category: 'Site' },
  { key: 'site-safety', name: 'Site safety supervision', category: 'Safety' },
  { key: 'pvsyst', name: 'Solar plant design (PVsyst)', category: 'Design' },
  { key: 'cad', name: 'AutoCAD drafting', category: 'Design' },
] as const;

export const STARTING_CERTIFICATIONS = [
  { key: 'height', name: 'Working at height', validityMonths: 36, safetyCritical: true },
  { key: 'electrical', name: 'Electrical work permit', validityMonths: 60, safetyCritical: true },
  { key: 'first-aid', name: 'First aid at work', validityMonths: 36, safetyCritical: true },
  { key: 'fire', name: 'Fire warden', validityMonths: 24, safetyCritical: false },
] as const;

export const STARTING_TRAININGS = [
  {
    key: 'safety-induction',
    name: 'Site safety induction',
    category: 'induction',
    description: 'What everyone needs to know before a first visit to a site.',
  },
  {
    key: 'height',
    name: 'Working at height refresher',
    category: 'safety',
    description: 'Harnesses, anchor points, ladders and roof work.',
  },
  {
    key: 'electrical',
    name: 'Electrical safety on DC and AC sides',
    category: 'safety',
    description: 'Isolation, lock-out and testing for dead on a solar plant.',
  },
  {
    key: 'posh',
    name: 'Prevention of sexual harassment awareness',
    category: 'posh',
    description: 'What the law and the company ask of everyone at work.',
  },
] as const;

const TEMPLATE_FIELDS = [
  { key: 'employeeName', label: 'Employee name', type: 'text', required: true, sensitive: false },
  { key: 'positionTitle', label: 'Position', type: 'text', required: false, sensitive: false },
  { key: 'department', label: 'Department', type: 'text', required: false, sensitive: false },
  { key: 'trainingName', label: 'Training', type: 'text', required: true, sensitive: false },
  {
    key: 'passedOn',
    label: 'Passed on',
    type: 'date',
    format: 'd MMMM yyyy',
    required: true,
    sensitive: false,
  },
];

const TEMPLATE_BODY = `<p class="subject">Certificate of completion</p>
<p>This certifies that {{employeeName}} has passed the assessment of the training below.</p>
<table class="details">
<tr><td class="label">Training</td><td>{{trainingName}}</td></tr>
<tr><td class="label">Position</td><td>{{positionTitle}}</td></tr>
<tr><td class="label">Department</td><td>{{department}}</td></tr>
<tr><td class="label">Passed on</td><td>{{passedOn}}</td></tr>
</table>
<p>Issued by {{@entityName}}.</p>`;

async function applyTemplate(ctx: ReferenceContext): Promise<void> {
  const { db, orgId } = ctx;
  await ctx.once(`learning:template:${PASS_TEMPLATE_KEY}`, async () => {
    const [existing] = await db
      .select({ id: documentTemplates.id })
      .from(documentTemplates)
      .where(and(eq(documentTemplates.orgId, orgId), eq(documentTemplates.key, PASS_TEMPLATE_KEY)));
    if (existing) return false;
    const id = ctx.id(`learning:template:${PASS_TEMPLATE_KEY}`);
    await db.insert(documentTemplates).values({
      id,
      orgId,
      key: PASS_TEMPLATE_KEY,
      kind: 'letter',
      name: ctx.demo ? 'Training certificate (invented demo wording)' : 'Training certificate',
      description: ctx.demo
        ? 'Invented demo wording. The company replaces it with its own through the template service.'
        : 'Starting wording. The company replaces it with its own through the template service.',
      numberKind: null,
      documentTypeKey: PASS_DOCUMENT_TYPE,
    });
    await db.insert(documentTemplateVersions).values({
      id: ctx.id(`learning:template:${PASS_TEMPLATE_KEY}:v1`),
      orgId,
      templateId: id,
      versionNo: 1,
      // On a real site the company publishes its wording through the template approval first.
      status: ctx.demo ? 'published' : 'draft',
      subject: 'Certificate of completion',
      bodyHtml: TEMPLATE_BODY,
      fields: TEMPLATE_FIELDS as never,
      options: {},
      ...(ctx.demo ? { publishedAt: new Date('2024-04-01T00:00:00+05:30') } : {}),
    });
    return true;
  });
}

/** Returns how many role permissions were added. */
export async function applyLearningReference(ctx: ReferenceContext): Promise<number> {
  const { db, orgId } = ctx;
  const permissions = await grantOnce(ctx, 'learning', ROLE_GRANTS);

  await ctx.once('learning:settings', async () => {
    const made = await db
      .insert(learningSettings)
      .values({ id: ctx.id('learning:settings'), orgId, ...STARTING_SETTINGS })
      .onConflictDoNothing()
      .returning({ id: learningSettings.id });
    return made.length > 0;
  });

  const types = [
    {
      key: CERTIFICATE_DOCUMENT_TYPE,
      name: 'Skill or safety certificate',
      allowedMediaTypes: ['application/pdf', 'image/png', 'image/jpeg'],
      maxSizeBytes: 8 * MB,
    },
    {
      key: MATERIAL_DOCUMENT_TYPE,
      name: 'Training material',
      allowedMediaTypes: ['application/pdf'],
      maxSizeBytes: 20 * MB,
    },
    {
      key: PASS_DOCUMENT_TYPE,
      name: 'Training certificate',
      allowedMediaTypes: ['application/pdf'],
      maxSizeBytes: 8 * MB,
    },
  ];
  for (const type of types) {
    await documentTypeOnce(ctx, `learning:document-type:${type.key}`, type.key, () =>
      db
        .insert(documentTypes)
        .values({
          id: ctx.id(`learning:document-type:${type.key}`),
          orgId,
          retentionDays: 2920,
          sensitive: false,
          ...type,
        })
        .onConflictDoNothing(),
    );
  }

  for (const skill of STARTING_SKILLS) {
    await ctx.once(`learning:skill:${skill.key}`, async () => {
      const made = await db
        .insert(learningSkills)
        .values({
          id: ctx.id(`learning:skill:${skill.key}`),
          orgId,
          name: skill.name,
          category: skill.category,
        })
        .onConflictDoNothing()
        .returning({ id: learningSkills.id });
      return made.length > 0;
    });
  }
  for (const type of STARTING_CERTIFICATIONS) {
    await ctx.once(`learning:certification:${type.key}`, async () => {
      const made = await db
        .insert(learningCertificationTypes)
        .values({
          id: ctx.id(`learning:certification:${type.key}`),
          orgId,
          name: type.name,
          validityMonths: type.validityMonths,
          safetyCritical: type.safetyCritical,
        })
        .onConflictDoNothing()
        .returning({ id: learningCertificationTypes.id });
      return made.length > 0;
    });
  }
  for (const training of STARTING_TRAININGS) {
    await ctx.once(`learning:training:${training.key}`, async () => {
      const made = await db
        .insert(learningTrainings)
        .values({
          id: ctx.id(`learning:training:${training.key}`),
          orgId,
          name: training.name,
          category: training.category,
          description: training.description,
        })
        .onConflictDoNothing()
        .returning({ id: learningTrainings.id });
      return made.length > 0;
    });
  }
  await applyTemplate(ctx);
  return permissions;
}

export const reference = defineReferenceData({
  module: 'learning',
  register: registerLearningModule,
  apply: async (ctx) => {
    await applyLearningReference(ctx);
  },
});
