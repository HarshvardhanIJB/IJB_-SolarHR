import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  documentTemplates,
  documentTemplateVersions,
  documentTypes,
  onboardingChecklistItems,
  onboardingInsuranceRules,
  onboardingSettings,
  onboardingTaxHeads,
  onboardingWordings,
  rolePermissions,
  roles,
  type Database,
  type Executor,
} from '@solarhr/db';
import { DOCUMENT_TYPES, ROLE_GRANTS } from './permissions';
import { FORM_TEMPLATE_DEFS } from './forms';
import type { Condition } from './applicability';
import './register';

/*
 * Reference data of onboarding (WP-17): permissions on the starter roles, the numbers (days to
 * follow, reminder leads, first month of the year, age of majority), the checklist, the wording of the
 * consents, the heads of the tax declaration, who may be covered by insurance, the document types
 * and the four statutory form templates (published at once; HR edits them through the template
 * service). Every value here is an invented demo value that an administrator replaces with the
 * company's own: policy lives in data, never in code. Idempotent.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:onboarding:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export const DEMO_TO_FOLLOW_DAYS = 30;
export const DEMO_DUE_DAYS_BEFORE_JOINING = 3;
export const DEMO_REMINDER_DAYS = [7, 3, 1];
export const DEMO_FY_START_MONTH = 4;
export const DEMO_MINOR_AGE_YEARS = 18;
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

interface DemoDocument {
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

export const DEMO_CHECKLIST: DemoDocument[] = [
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

const INSURANCE_RULES = [
  { relation: 'spouse', label: 'Spouse', maxAgeYears: null, maxCount: 1 },
  { relation: 'child', label: 'Child', maxAgeYears: 25, maxCount: 3 },
  { relation: 'father', label: 'Father', maxAgeYears: null, maxCount: 1 },
  { relation: 'mother', label: 'Mother', maxAgeYears: null, maxCount: 1 },
];

export interface OnboardingSeedSummary {
  permissions: number;
  checklistItems: number;
}

export async function seedOnboardingReference(
  tx: Executor,
  orgId: string,
): Promise<OnboardingSeedSummary> {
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
    .insert(onboardingSettings)
    .values({
      id: demoId('settings'),
      orgId,
      toFollowDays: DEMO_TO_FOLLOW_DAYS,
      dueDaysBeforeJoining: DEMO_DUE_DAYS_BEFORE_JOINING,
      reminderDays: DEMO_REMINDER_DAYS,
      fyStartMonth: DEMO_FY_START_MONTH,
      minorAgeYears: DEMO_MINOR_AGE_YEARS,
    })
    .onConflictDoNothing();

  let checklistItems = 0;
  let order = 0;
  for (const doc of DEMO_CHECKLIST) {
    order += 10;
    const inserted = await tx
      .insert(onboardingChecklistItems)
      .values({
        id: demoId(`checklist:${doc.key}`),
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
        sortOrder: order,
        effectiveFrom: FROM,
      })
      .onConflictDoNothing()
      .returning({ id: onboardingChecklistItems.id });
    checklistItems += inserted.length;
  }

  for (const w of WORDINGS) {
    await tx
      .insert(onboardingWordings)
      .values({
        id: demoId(`wording:${w.kind}:v1`),
        orgId,
        version: '2024-1',
        effectiveFrom: FROM,
        ...w,
      })
      .onConflictDoNothing();
  }
  let sort = 0;
  for (const head of TAX_HEADS) {
    sort += 10;
    await tx
      .insert(onboardingTaxHeads)
      .values({
        id: demoId(`tax-head:${head.key}`),
        orgId,
        sortOrder: sort,
        effectiveFrom: FROM,
        ...head,
      })
      .onConflictDoNothing();
  }
  for (const rule of INSURANCE_RULES) {
    await tx
      .insert(onboardingInsuranceRules)
      .values({ id: demoId(`insurance:${rule.relation}`), orgId, effectiveFrom: FROM, ...rule })
      .onConflictDoNothing();
  }

  const types = [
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
  ];
  for (const type of types) {
    await tx
      .insert(documentTypes)
      .values({
        id: demoId(`document-type:${type.key}`),
        orgId,
        key: type.key,
        name: type.name,
        allowedMediaTypes: type.media,
        maxSizeBytes: 8 * MB,
        retentionDays: 2920,
        sensitive: type.sensitive,
        // Through the platform's document routes only people who work onboarding cases read them.
        readPermission: 'onboarding.document.read',
      })
      .onConflictDoNothing();
  }

  for (const def of FORM_TEMPLATE_DEFS) {
    const id = demoId(`template:${def.key}`);
    await tx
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
      .onConflictDoNothing();
    const versionId = demoId(`template:${def.key}:v1`);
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
        subject: def.subject,
        bodyHtml: def.bodyHtml,
        fields: def.fields as never,
        options: {},
        publishedAt: new Date('2024-04-01T00:00:00+05:30'),
      });
    }
  }
  return { permissions, checklistItems };
}

export async function seedOnboarding(db: Database, orgId: string): Promise<OnboardingSeedSummary> {
  return db.transaction((tx) => seedOnboardingReference(tx, orgId));
}
