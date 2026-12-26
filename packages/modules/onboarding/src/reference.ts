import { and, eq } from '@solarhr/db/orm';
import {
  documentTemplates,
  documentTemplateVersions,
  documentTypes,
  onboardingChecklistItems,
  onboardingSettings,
  onboardingTaxHeads,
  onboardingWordings,
  type Database,
} from '@solarhr/db';
import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import {
  DOCUMENT_TYPES,
  KIT_REVEAL_ENTITY,
  onboardingPermissions,
  ROLE_GRANTS,
} from './permissions';
import { FORM_TEMPLATE_DEFS } from './forms';
import type { Condition } from './applicability';
import './register';

/*
 * Reference data of onboarding (WP-17), applied once per organisation: permissions on the starter
 * roles, the settings row (onboarding cannot run without one and the settings screen only edits
 * it), the starting checklist, the wording of the consents, the heads of the tax declaration, the
 * document types and the four statutory form templates (published at once; HR edits them through
 * the template service). The numbers and the checklist are starting values an administrator
 * replaces with the company's own: policy lives in data, never in code. Who may be covered by
 * insurance is the company's policy: the demo seed adds invented rules (seed.ts).
 */

/** Starting numbers of the settings row (the demo uses the same). */
export const STARTER_SETTINGS = {
  toFollowDays: 30,
  dueDaysBeforeJoining: 3,
  reminderDays: [7, 3, 1],
  fyStartMonth: 4,
  minorAgeYears: 18,
};
const FROM = '2024-04-01';

const PDF = 'application/pdf';
const IMAGES = ['image/jpeg', 'image/png', 'image/webp'];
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

interface ChecklistDocument {
  key: string;
  label: string;
  hint: string;
  category: 'identity' | 'education' | 'employment' | 'statutory' | 'other';
  type: string;
  kinds: ('pdf' | 'image')[];
  mandatory: boolean;
  relatesTo?: string;
  original?: boolean;
  toFollow?: boolean;
  conditions?: Condition[];
}

export const STARTER_CHECKLIST: ChecklistDocument[] = [
  {
    key: 'photograph',
    label: 'Passport-size photograph',
    hint: 'A recent photograph on a plain background, for your identity card.',
    category: 'identity',
    type: DOCUMENT_TYPES.identity,
    kinds: ['image'],
    mandatory: true,
  },
  {
    key: 'pan_card',
    relatesTo: 'identity',
    label: 'PAN card',
    hint: 'A clear copy of the front of your card. We need it for tax.',
    category: 'identity',
    type: DOCUMENT_TYPES.identity,
    kinds: ['pdf', 'image'],
    mandatory: true,
  },
  {
    key: 'aadhaar_card',
    relatesTo: 'identity',
    label: 'Aadhaar card',
    hint: 'A clear copy of your Aadhaar. We keep it only for the purpose you agree to.',
    category: 'identity',
    type: DOCUMENT_TYPES.identity,
    kinds: ['pdf', 'image'],
    mandatory: true,
  },
  {
    key: 'address_proof',
    relatesTo: 'address',
    label: 'Proof of your current address',
    hint: 'A recent utility bill, rent agreement or similar showing where you live now.',
    category: 'identity',
    type: DOCUMENT_TYPES.identity,
    kinds: ['pdf', 'image'],
    mandatory: true,
    toFollow: true,
  },
  {
    key: 'bank_proof',
    relatesTo: 'bank',
    label: 'Cancelled cheque or first page of your passbook',
    hint: 'Shows your name, account number and the branch code, so your salary reaches the right account.',
    category: 'statutory',
    type: DOCUMENT_TYPES.identity,
    kinds: ['pdf', 'image'],
    mandatory: true,
  },
  {
    key: 'highest_qualification',
    relatesTo: 'education',
    label: 'Certificate of your highest qualification',
    hint: 'The degree or diploma certificate. HR will ask to see the original on your first day.',
    category: 'education',
    type: DOCUMENT_TYPES.education,
    kinds: ['pdf', 'image'],
    mandatory: true,
    original: true,
    toFollow: true,
  },
  {
    key: 'relieving_letter',
    relatesTo: 'experience',
    label: 'Relieving letter from your last employer',
    hint: 'Shows you have left your last job in good standing.',
    category: 'employment',
    type: DOCUMENT_TYPES.employment,
    kinds: ['pdf', 'image'],
    mandatory: true,
    toFollow: true,
    conditions: [when('firstJob', 'eq', false)],
  },
  {
    key: 'recent_payslips',
    relatesTo: 'experience',
    label: 'Your last three payslips',
    hint: 'From your last employer. Optional, but it helps us set up your pay correctly.',
    category: 'employment',
    type: DOCUMENT_TYPES.employment,
    kinds: ['pdf'],
    mandatory: false,
    conditions: [when('firstJob', 'eq', false)],
  },
  {
    key: 'previous_income_statement',
    relatesTo: 'tax',
    label: 'Income and tax statement from your last employer',
    hint: 'You are joining part-way through the financial year, so we need what you have already earned and paid this year.',
    category: 'statutory',
    type: DOCUMENT_TYPES.employment,
    kinds: ['pdf', 'image'],
    mandatory: true,
    toFollow: true,
    conditions: [when('joinsMidYear', 'eq', true), when('firstJob', 'eq', false)],
  },
  {
    key: 'site_fitness',
    label: 'Medical fitness certificate for work at a project site',
    hint: 'Your place of work is a project site, where a medical fitness certificate is needed.',
    category: 'other',
    type: DOCUMENT_TYPES.other,
    kinds: ['pdf', 'image'],
    mandatory: true,
    conditions: [when('postingKind', 'eq', 'site')],
  },
  {
    key: 'insurance_card',
    label: 'Your insurance card, if you already have one',
    hint: 'You will be covered by the employees’ state insurance scheme. If you already hold a card, share it.',
    category: 'statutory',
    type: DOCUMENT_TYPES.other,
    kinds: ['pdf', 'image'],
    mandatory: false,
    conditions: [when('esiApplies', 'eq', true)],
  },
];

const WORDINGS = [
  {
    kind: 'background_verification',
    title: 'Consent to background verification',
    body: 'I agree that the company may verify the details and documents I have given, including my identity, address, education and earlier employment, with the people and institutions I have named, and through a verification agency the company appoints. I understand that my appointment depends on the result and that I can ask what was checked.',
  },
  {
    kind: 'data_protection',
    title: 'How the company handles your personal data',
    body: 'The company collects the details and documents in your joining formalities to employ you, to pay you, to meet its legal duties (for example provident fund, insurance and tax) and to keep its records. They are seen only by the people who need them for those purposes, stored securely, and kept for as long as the law and the employment require. You can ask to see them, to correct them and to know who has seen them.',
  },
  {
    kind: 'aadhaar',
    title: 'Consent to collect your Aadhaar number',
    body: 'I agree that the company may collect my Aadhaar number and a copy of my Aadhaar, only to confirm my identity and to set up the statutory benefits it must provide me. It will be stored in encrypted form, shown to people only in part, and used for nothing else.',
  },
];

const TAX_HEADS = [
  {
    key: 'savings',
    label: 'Savings and insurance investments',
    hint: 'Provident fund, life insurance premium, tax-saving deposits and similar.',
    regimes: ['old'],
  },
  {
    key: 'medical_insurance',
    label: 'Medical insurance premium',
    hint: 'For yourself, your family and your parents.',
    regimes: ['old'],
  },
  {
    key: 'housing_loan_interest',
    label: 'Interest on a housing loan',
    hint: 'On the home you live in.',
    regimes: ['old'],
  },
  {
    key: 'rent',
    label: 'Rent you pay',
    hint: 'The rent you pay in a year, if you do not own the house you live in.',
    regimes: ['old'],
  },
  {
    key: 'education_loan_interest',
    label: 'Interest on an education loan',
    hint: 'On a loan taken for your own or your family’s study.',
    regimes: ['old'],
  },
  {
    key: 'pension_contribution',
    label: 'Pension contribution (employer scheme)',
    hint: 'If you put money into a notified pension scheme through the company.',
    regimes: ['old', 'new'],
  },
];

const DOCUMENT_TYPE_DEFS = [
  {
    key: DOCUMENT_TYPES.identity,
    name: 'Onboarding: identity and address documents',
    sensitive: true,
    media: [PDF, ...IMAGES],
  },
  {
    key: DOCUMENT_TYPES.education,
    name: 'Onboarding: education documents',
    sensitive: false,
    media: [PDF, ...IMAGES],
  },
  {
    key: DOCUMENT_TYPES.employment,
    name: 'Onboarding: earlier employment documents',
    sensitive: false,
    media: [PDF, ...IMAGES],
  },
  {
    key: DOCUMENT_TYPES.other,
    name: 'Onboarding: other documents',
    sensitive: false,
    media: [PDF, ...IMAGES],
  },
  {
    key: DOCUMENT_TYPES.signedForm,
    name: 'Onboarding: form signed on paper',
    sensitive: true,
    media: [PDF, ...IMAGES],
  },
  {
    key: DOCUMENT_TYPES.generatedForm,
    name: 'Onboarding: statutory declaration',
    sensitive: true,
    media: [PDF],
  },
  {
    key: DOCUMENT_TYPES.identityForm,
    name: 'Onboarding: joining form with identity numbers in full',
    sensitive: true,
    media: [PDF, ...IMAGES],
    // No role holds this: the module opens the file after checking who is asking.
    readPermission: onboardingPermissions['onboarding.identity_form.file_access'],
  },
];

export interface OnboardingReferenceSummary {
  permissions: number;
  checklistItems: number;
}

export async function applyOnboardingReference(
  ctx: ReferenceContext,
): Promise<OnboardingReferenceSummary> {
  const { orgId } = ctx;
  const permissions = await grantOnce(ctx, 'onboarding', ROLE_GRANTS);
  await workflowOnce(ctx, 'onboarding', `onboarding:workflow:${KIT_REVEAL_ENTITY}:v1`, {
    entityType: KIT_REVEAL_ENTITY,
    name: 'Joining form: identity numbers printed in full (a second person)',
    effectiveFrom: new Date(`${FROM}T00:00:00+05:30`),
    fallbackRoleKey: 'admin',
    steps: [
      {
        name: 'Approve what the form prints',
        approver: { kind: 'role' as const, ref: 'hr_admin' },
        slaHours: 48,
        escalateAfterHours: 48,
        escalateTo: { kind: 'role' as const, ref: 'admin' },
      },
    ],
  });

  await ctx.once('onboarding:setting:onboarding_settings', async () => {
    const inserted = await ctx.db
      .insert(onboardingSettings)
      .values({ id: ctx.id('onboarding:settings'), orgId, ...STARTER_SETTINGS })
      .onConflictDoNothing()
      .returning({ id: onboardingSettings.id });
    return inserted.length > 0;
  });

  let checklistItems = 0;
  let order = 0;
  for (const doc of STARTER_CHECKLIST) {
    order += 10;
    const sortOrder = order;
    await ctx.once(`onboarding:checklist-item:${doc.key}`, async () => {
      const inserted = await ctx.db
        .insert(onboardingChecklistItems)
        .values({
          id: ctx.id(`onboarding:checklist:${doc.key}`),
          orgId,
          key: doc.key,
          label: doc.label,
          hint: doc.hint,
          category: doc.category,
          relatesTo: doc.relatesTo ?? null,
          mandatory: doc.mandatory,
          documentTypeKey: doc.type,
          fileKinds: doc.kinds,
          originalRequired: doc.original ?? false,
          toFollowAllowed: doc.toFollow ?? false,
          conditions: (doc.conditions ?? []) as unknown[],
          sortOrder,
          effectiveFrom: FROM,
        })
        .onConflictDoNothing()
        .returning({ id: onboardingChecklistItems.id });
      checklistItems += inserted.length;
      return inserted.length > 0;
    });
  }

  for (const w of WORDINGS) {
    await ctx.once(`onboarding:wording:${w.kind}:v1`, async () => {
      const inserted = await ctx.db
        .insert(onboardingWordings)
        .values({
          id: ctx.id(`onboarding:wording:${w.kind}:v1`),
          orgId,
          version: '2024-1',
          effectiveFrom: FROM,
          ...w,
        })
        .onConflictDoNothing()
        .returning({ id: onboardingWordings.id });
      return inserted.length > 0;
    });
  }
  let sort = 0;
  for (const head of TAX_HEADS) {
    sort += 10;
    const sortOrder = sort;
    await ctx.once(`onboarding:tax-head:${head.key}`, async () => {
      const inserted = await ctx.db
        .insert(onboardingTaxHeads)
        .values({
          id: ctx.id(`onboarding:tax-head:${head.key}`),
          orgId,
          sortOrder,
          effectiveFrom: FROM,
          ...head,
        })
        .onConflictDoNothing()
        .returning({ id: onboardingTaxHeads.id });
      return inserted.length > 0;
    });
  }

  for (const type of DOCUMENT_TYPE_DEFS) {
    await ctx.once(`onboarding:document-type:${type.key}`, async () => {
      const inserted = await ctx.db
        .insert(documentTypes)
        .values({
          shipped: true,
          id: ctx.id(`onboarding:document-type:${type.key}`),
          orgId,
          key: type.key,
          name: type.name,
          allowedMediaTypes: type.media,
          maxSizeBytes: 8 * MB,
          retentionDays: 2920,
          sensitive: type.sensitive,
          // Through the platform's document routes only people who work onboarding cases read them.
          readPermission:
            'readPermission' in type ? type.readPermission : 'onboarding.document.read',
        })
        .onConflictDoNothing()
        .returning({ id: documentTypes.id });
      return inserted.length > 0;
    });
  }

  for (const def of FORM_TEMPLATE_DEFS) {
    await ctx.once(`onboarding:template:${def.key}`, async () => {
      const id = ctx.id(`onboarding:template:${def.key}`);
      const inserted = await ctx.db
        .insert(documentTemplates)
        .values({
          id,
          orgId,
          key: def.key,
          kind: 'letter',
          name: def.name,
          description:
            'A statutory declaration made from the joiner’s record for them to sign online. The layout is a draft: the company’s consultant signs off the final wording.',
          numberKind: null,
          documentTypeKey: DOCUMENT_TYPES.generatedForm,
        })
        .onConflictDoNothing()
        .returning({ id: documentTemplates.id });
      // The key is already held by a template of the organisation's own: adopt it, add nothing.
      if (inserted.length === 0 && !(await ownsTemplate(ctx.db, id))) return false;
      const versionId = ctx.id(`onboarding:template:${def.key}:v1`);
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
        templateId: id,
        versionNo: 1,
        status: 'published',
        subject: def.subject,
        bodyHtml: def.bodyHtml,
        fields: def.fields as never,
        options: {},
        publishedAt: new Date('2024-04-01T00:00:00+05:30'),
      });
      return true;
    });
  }
  return { permissions, checklistItems };
}

export const reference = defineReferenceData({
  module: 'onboarding',
  apply: async (ctx) => {
    await applyOnboardingReference(ctx);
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
