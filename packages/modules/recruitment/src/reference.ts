import { and, eq } from '@solarhr/db/orm';
import { documentTypes, sequenceFormats, sourceTypes } from '@solarhr/db';
import { defineReferenceData, grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import { DEMO_DIRECTOR_GRADE_RANK, REQUISITION_WORKFLOW_NAME } from './permissions';
import {
  RESUME_DOCUMENT_TYPE,
  RESUME_MAX_BYTES,
  RESUME_MEDIA_TYPES,
} from './applications/validate';
import { SOURCE_KEYS } from './sources/service';
import { applyPipelineReference } from './pipeline/seed';
import { applyInterviewReference } from './interviews/seed';
import { registerRequisitionApproval } from './requisitions/service';
import { registerDecisionApproval } from './scorecards/decision';

/*
 * Recruitment's reference data (WP-13 to WP-15), applied once per organisation: permissions on the
 * starter roles, the source types, the resume document type, the requisition and application
 * number formats and the requisition workflow (its second version; core adds the first), then the
 * pipeline's (pipeline/seed.ts) and the interviews' (interviews/seed.ts) reference items. A real
 * site gets the requisition workflow without the demo's grade threshold. Job description
 * templates, agencies, tags, rounds, the scorecard and requisitions are demo data (the seeds).
 */

const ALL = [
  'recruitment.requisition.read',
  'recruitment.requisition.create',
  'recruitment.requisition.manage',
  'recruitment.opening.read',
  'recruitment.opening.manage',
  'recruitment.jd.read',
  'recruitment.jd.manage',
  'recruitment.source.read',
  'recruitment.source.manage',
  'recruitment.application.read',
  'recruitment.application.create',
  'recruitment.application.contact.read',
];

/** WP-19: HR sees every requisition in scope and records costs; a hiring manager sees their own. */
const ANALYTICS_HR = [
  'recruitment.analytics.read',
  'recruitment.analytics.read_all',
  'recruitment.cost.manage',
];

const rolePermissionAdditions: Record<string, string[]> = {
  admin: ['recruitment.*'],
  hr_admin: [...ALL, ...ANALYTICS_HR],
  hr_executive: [
    ...ALL.filter(
      (p) => !['recruitment.requisition.manage', 'recruitment.source.manage'].includes(p),
    ),
    ...ANALYTICS_HR,
  ],
  hiring_manager: [
    'recruitment.analytics.read',
    'recruitment.requisition.read',
    'recruitment.requisition.create',
    'recruitment.opening.read',
    'recruitment.jd.read',
    'recruitment.application.read',
    'documents.document.read',
  ],
  director: ['recruitment.requisition.read', 'recruitment.opening.read', 'recruitment.jd.read'],
};

const SOURCE_NAMES: Record<(typeof SOURCE_KEYS)[number], string> = {
  career_page: 'Career page',
  referral: 'Employee referral',
  agency: 'Agency',
  job_board: 'Job board',
  walk_in: 'Walk-in',
  internal_move: 'Internal move',
};

/** Returns how many of recruitment's own role permissions were added (not the pipeline's). */
export async function applyRecruitmentReference(ctx: ReferenceContext): Promise<number> {
  const { orgId } = ctx;
  const permissions = await grantOnce(ctx, 'recruitment', rolePermissionAdditions);

  for (const key of SOURCE_KEYS) {
    await ctx.once(`recruitment:source-type:${key}`, async () => {
      const inserted = await ctx.db
        .insert(sourceTypes)
        .values({ id: ctx.id(`recruitment:source:${key}`), orgId, key, name: SOURCE_NAMES[key] })
        .onConflictDoNothing()
        .returning({ id: sourceTypes.id });
      return inserted.length > 0;
    });
  }

  await ctx.once(`recruitment:document-type:${RESUME_DOCUMENT_TYPE}`, async () => {
    const inserted = await ctx.db
      .insert(documentTypes)
      .values({
        shipped: true,
        id: ctx.id('recruitment:document-type:resume'),
        orgId,
        key: RESUME_DOCUMENT_TYPE,
        name: 'Resume',
        allowedMediaTypes: [...RESUME_MEDIA_TYPES],
        maxSizeBytes: RESUME_MAX_BYTES,
        readPermission: 'recruitment.application.read',
        retentionDays: 730,
      })
      .onConflictDoNothing()
      .returning({ id: documentTypes.id });
    return inserted.length > 0;
  });

  for (const [kind, template] of [
    ['requisition', 'REQ/{ENTITY}/{FY_SHORT}/{SEQ:4}'],
    ['application', 'APP/{FY_SHORT}/{SEQ:5}'],
  ] as const) {
    await ctx.once(`recruitment:sequence-format:${kind}`, async () => {
      const [existing] = await ctx.db
        .select({ id: sequenceFormats.id })
        .from(sequenceFormats)
        .where(and(eq(sequenceFormats.orgId, orgId), eq(sequenceFormats.kind, kind)));
      if (existing) return false;
      await ctx.db
        .insert(sequenceFormats)
        .values({ orgId, legalEntityId: null, kind, template, reset: 'yearly', yearStartMonth: 4 });
      return true;
    });
  }

  // Workflow: department head, HR, then a director step when the seat's grade rank is at or
  // below the threshold. The threshold is data in the workflow, not code (the demo's only).
  await workflowOnce(
    ctx,
    'recruitment',
    'recruitment:workflow:recruitment.requisition:v2',
    {
      entityType: 'recruitment.requisition',
      name: ctx.demo ? REQUISITION_WORKFLOW_NAME : 'Manpower requisition approval',
      effectiveFrom: new Date('2024-05-01T00:00:00+05:30'),
      fallbackRoleKey: 'hr_admin',
      steps: [
        {
          name: 'Department head',
          approver: { kind: 'resolver', ref: 'department_head' },
          slaHours: 48,
          escalateAfterHours: 24,
          escalateTo: { kind: 'role', ref: 'hr_admin' },
        },
        { name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 48 },
        {
          name: 'Director approval',
          approver: { kind: 'role', ref: 'director' },
          conditions: [{ fact: 'gradeRank', op: 'lte', value: DEMO_DIRECTOR_GRADE_RANK }],
          slaHours: 72,
        },
      ],
    },
    2,
  );

  await applyPipelineReference(ctx);
  await applyInterviewReference(ctx);
  return permissions;
}

export const reference = defineReferenceData({
  module: 'recruitment',
  // The two approval entities only: registerRecruitmentModule (index.ts) also adds the pipeline's
  // hooks, which a second call would add twice.
  register: () => {
    registerRequisitionApproval();
    registerDecisionApproval();
  },
  apply: async (ctx) => {
    await applyRecruitmentReference(ctx);
  },
});
