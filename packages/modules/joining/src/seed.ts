import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  joiningPlanTemplates,
  joiningPolicies,
  joiningPolicyVersions,
  type Database,
  type Executor,
} from '@solarhr/db';
import { createReferenceContext, systemActor, withScope } from '@solarhr/core';
import { storeDocument, type DocumentDeps } from '@solarhr/core/documents';
import type { Condition } from './applicability';
import { simplePdf } from './pdf';
import { DOCUMENT_TYPES, TEMPLATES } from './permissions';
import { applyJoiningReference, when } from './reference';
import './register';

export {
  DEMO_POLICY_REMINDER_DAYS,
  DEMO_PROBATION_DUE_SOON_DAYS,
  DEMO_PROBATION_MAX_TOTAL_MONTHS,
  DEMO_PROBATION_REMINDER_DAYS,
  DEMO_SIGNING_WINDOW_DAYS,
  DEMO_TASK_REMINDER_DAYS,
  DEMO_TASKS,
  DEMO_WELCOME_DAYS_AFTER_JOINING,
  TEMPLATE_DEFS,
} from './reference';

/*
 * Demo data of joining (WP-18): joining's reference data (./reference.ts: roles for task owners,
 * grants, the settings row, task templates, document types, templates and workflows, with the
 * demo's ids and names), then the invented welcome plans and the policy library with short
 * invented texts. Every value here is an invented demo value that an administrator replaces with
 * the company's own: policy lives in data, never in code. Idempotent.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:joining:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

const FROM = '2024-04-01';
const PDF = 'application/pdf';

interface DemoPlan {
  key: string;
  title: string;
  location?: 'head_office' | 'branch' | 'project_site';
  items: { when: 'first_day' | 'first_week'; time?: string; text: string }[];
}

export const DEMO_PLANS: DemoPlan[] = [
  {
    key: 'plan_general',
    title: 'Your first days',
    items: [
      {
        when: 'first_day',
        time: '09:30',
        text: 'Meet HR at reception for your identity card and laptop.',
      },
      { when: 'first_day', time: '11:00', text: 'Meet your manager and your team.' },
      { when: 'first_day', time: '14:00', text: 'Company induction: who we are and how we work.' },
      { when: 'first_week', text: 'Complete your policies and the remaining documents.' },
      { when: 'first_week', text: 'Sit with your buddy and learn the tools your team uses.' },
    ],
  },
  {
    key: 'plan_site',
    title: 'Your first days at a project site',
    location: 'project_site',
    items: [
      {
        when: 'first_day',
        time: '08:00',
        text: 'Report to the site office with your protective equipment.',
      },
      { when: 'first_day', time: '09:00', text: 'Site safety briefing with the site supervisor.' },
      { when: 'first_day', time: '11:00', text: 'Walk the site with your manager.' },
      { when: 'first_week', text: 'Shadow the site team and learn the daily reporting.' },
      { when: 'first_week', text: 'Complete your safety undertaking and the remaining documents.' },
    ],
  },
];

interface DemoPolicy {
  key: string;
  title: string;
  description: string;
  kind: 'document' | 'undertaking';
  timing: 'before_joining' | 'after_joining';
  dueDays?: number;
  conditions?: Condition[];
  template?: string;
  text?: string[];
}

/** Short invented policy texts. The real wording is the company's to load through the library. */
export const DEMO_POLICIES: DemoPolicy[] = [
  {
    key: 'code_of_conduct',
    title: 'Code of conduct',
    description: 'How we behave with each other, with customers and with the company’s property.',
    kind: 'document',
    timing: 'before_joining',
    text: [
      'Treat everyone with respect.',
      'Use company property only for company work.',
      'Report anything that looks wrong to your manager or to HR.',
      'This is an invented demo text. The company loads its own wording.',
    ],
  },
  {
    key: 'posh_policy',
    title: 'Prevention of sexual harassment',
    description: 'What is not acceptable at work and how to raise a concern safely.',
    kind: 'document',
    timing: 'before_joining',
    text: [
      'Harassment of any kind is not acceptable.',
      'Concerns can be raised with the internal committee in confidence.',
      'Nobody is treated unfairly for raising a concern in good faith.',
      'This is an invented demo text. The company loads its own wording.',
    ],
  },
  {
    key: 'it_use_policy',
    title: 'IT and information security use',
    description: 'How to use your laptop, email and company data safely.',
    kind: 'document',
    timing: 'before_joining',
    text: [
      'Keep your password to yourself.',
      'Do not copy company data to personal devices or accounts.',
      'Lock your screen when you step away.',
      'This is an invented demo text. The company loads its own wording.',
    ],
  },
  {
    key: 'leave_attendance_policy',
    title: 'Leave and attendance rules',
    description: 'Working hours, how to apply for leave and how attendance is recorded.',
    kind: 'document',
    timing: 'after_joining',
    dueDays: 7,
    text: [
      'Mark your attendance every working day.',
      'Apply for leave in advance wherever you can.',
      'Your manager approves leave; HR keeps the record.',
      'This is an invented demo text. The company loads its own wording.',
    ],
  },
  {
    key: 'site_safety_undertaking',
    title: 'Site safety and mobility undertaking',
    description: 'Your promise to follow site safety rules and travel safely between sites.',
    kind: 'document',
    timing: 'before_joining',
    conditions: [when('postingKind', 'eq', 'site')],
    text: [
      'I will wear the protective equipment on site at all times.',
      'I will follow the instructions of the site supervisor.',
      'I will not enter an area I have not been cleared for.',
      'This is an invented demo text. The company loads its own wording.',
    ],
  },
  {
    key: 'confidentiality_ip',
    title: 'Confidentiality and intellectual property undertaking',
    description:
      'Your promise to keep company information confidential and to leave your work product with the company.',
    kind: 'undertaking',
    timing: 'before_joining',
    template: TEMPLATES.confidentiality,
  },
  {
    key: 'conflict_of_interest',
    title: 'Conflict of interest declaration',
    description: 'Tell us about any interest that could conflict with your work here.',
    kind: 'undertaking',
    timing: 'before_joining',
    template: TEMPLATES.conflict,
  },
];

export interface JoiningSeedSummary {
  permissions: number;
  tasks: number;
  policies: number;
}

/** The invented welcome plans (what the first days look like). */
async function seedPlans(tx: Executor, orgId: string) {
  let order = 0;
  for (const plan of DEMO_PLANS) {
    order += 10;
    await tx
      .insert(joiningPlanTemplates)
      .values({
        id: demoId(`plan:${plan.key}`),
        orgId,
        key: plan.key,
        title: plan.title,
        locationKind: plan.location ?? null,
        items: plan.items as unknown[],
        sortOrder: order,
        effectiveFrom: FROM,
      })
      .onConflictDoNothing();
  }
}

/**
 * The policy library: policies with a version each. Document policies are made as short PDFs and
 * stored through core documents (so they exist in the store, not just as rows); undertakings point
 * at their core template.
 */
async function seedPolicies(db: Database, orgId: string, deps: DocumentDeps) {
  let order = 0;
  for (const policy of DEMO_POLICIES) {
    order += 10;
    const policyId = demoId(`policy:${policy.key}`);
    await db
      .insert(joiningPolicies)
      .values({
        id: policyId,
        orgId,
        key: policy.key,
        title: policy.title,
        description: policy.description,
        kind: policy.kind,
        requiresAcknowledgement: true,
        conditions: (policy.conditions ?? []) as unknown[],
        timing: policy.timing,
        dueDaysAfterJoining: policy.timing === 'after_joining' ? (policy.dueDays ?? 7) : null,
        sortOrder: order,
        effectiveFrom: FROM,
      })
      .onConflictDoNothing();
    const [version] = await db
      .select({ id: joiningPolicyVersions.id })
      .from(joiningPolicyVersions)
      .where(
        and(eq(joiningPolicyVersions.policyId, policyId), eq(joiningPolicyVersions.versionNo, 1)),
      );
    if (version) continue;
    let documentId: string | null = null;
    if (policy.kind === 'document') {
      documentId = await withScope(db, systemActor(orgId), async (s) => {
        const { document } = await storeDocument(
          s,
          {
            // a file HR uploads, as the upload path would store it: named explicitly, because a file stored with no source is the system's.
            source: 'upload',
            typeKey: DOCUMENT_TYPES.policy,
            ownerEntityType: 'joining.policy',
            ownerEntityId: policyId,
            title: policy.title,
            fileName: `${policy.key}.pdf`,
            mediaType: PDF,
            bytes: simplePdf(policy.title, policy.text ?? []),
          },
          deps,
        );
        return document.id;
      });
    }
    await db.insert(joiningPolicyVersions).values({
      id: demoId(`policy:${policy.key}:v1`),
      orgId,
      policyId,
      versionNo: 1,
      documentId,
      templateKey: policy.kind === 'undertaking' ? (policy.template ?? null) : null,
      summary: 'First version (invented demo text)',
      effectiveFrom: FROM,
    });
  }
}

export async function seedJoining(
  db: Database,
  orgId: string,
  deps: DocumentDeps = {},
): Promise<JoiningSeedSummary> {
  // Reference data and welcome plans in one transaction (its ledger rows too); then the policies.
  const { permissions, tasks } = await db.transaction(async (tx) => {
    const { ctx } = await createReferenceContext(tx as unknown as Database, orgId, 'joining', {
      mode: 'demo',
    });
    const added = await applyJoiningReference(ctx);
    await seedPlans(tx, orgId);
    return added;
  });
  await seedPolicies(db, orgId, deps);
  return { permissions, tasks, policies: DEMO_POLICIES.length };
}
