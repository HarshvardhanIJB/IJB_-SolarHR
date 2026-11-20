import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  agencies,
  approvalWorkflows,
  departments,
  documentTypes,
  grades,
  jdTemplates,
  jdTemplateVersions,
  jobOpenings,
  locations,
  positions,
  requisitions,
  rolePermissions,
  roles,
  sequenceFormats,
  sourceTypes,
  trackingLinks,
  users,
  type Executor,
} from '@solarhr/db';
import { insertWorkflowVersion } from '@solarhr/core';
import { RESUME_MAX_BYTES, RESUME_MEDIA_TYPES } from './applications/validate';
import { SOURCE_KEYS } from './sources/service';

/*
 * Demo data for the invented organisation (WP-13): permissions on the starter roles, source types,
 * the resume document type, the requisition workflow, a few job description templates, two demo
 * requisitions and one published opening. Everything here is invented. The director threshold in
 * the workflow is a demo value, not policy. Idempotent: stable ids, inserts skip what exists.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:recruitment:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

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

const rolePermissionAdditions: Record<string, string[]> = {
  admin: ['recruitment.*'],
  hr_admin: ALL,
  hr_executive: ALL.filter(
    (p) => !['recruitment.requisition.manage', 'recruitment.source.manage'].includes(p),
  ),
  hiring_manager: [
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

/** Director approval applies to grades at or above this rank (0 = C-Suite, 3 = L3). Demo value. */
export const DEMO_DIRECTOR_GRADE_RANK = 3;

export const REQUISITION_WORKFLOW_NAME = 'Manpower requisition approval (by grade, demo)';

const templates = [
  {
    name: 'Design Engineer',
    summary:
      'Prepare and check solar plant designs: layouts, single-line diagrams and yield estimates for rooftop and ground-mount projects.',
    responsibilities: [
      'Prepare layouts and single-line diagrams for new projects',
      'Run yield and shading studies and document the assumptions',
      'Check designs against the site survey and the client brief',
      'Coordinate design changes with procurement and the site team',
    ],
    requirements:
      'B.E./B.Tech in Electrical or Mechanical engineering. Experience with solar design tools is an advantage.',
  },
  {
    name: 'Site Engineer',
    summary:
      'Run day-to-day installation on a solar site and keep work to the approved design, quality plan and safety rules.',
    responsibilities: [
      'Plan and supervise installation work packages',
      'Check material received against the bill of quantities',
      'Record daily progress and raise site issues early',
      'Follow the safety plan and report incidents the same day',
    ],
    requirements:
      'Diploma or degree in Electrical or Civil engineering. Comfortable working on site.',
  },
  {
    name: 'HR Executive',
    summary:
      'Support hiring, onboarding and employee records for a growing engineering and projects team.',
    responsibilities: [
      'Screen applications and schedule interviews',
      'Prepare onboarding documents and welcome new joiners',
      'Keep employee records accurate and up to date',
    ],
    requirements: 'Graduate with one to three years in HR operations. Clear written communication.',
  },
];

export interface RecruitmentSeedSummary {
  permissions: number;
  workflowAdded: boolean;
  templates: number;
}

export async function seedRecruitment(
  tx: Executor,
  orgId: string,
): Promise<RecruitmentSeedSummary> {
  let permissionCount = 0;
  for (const [roleKey, list] of Object.entries(rolePermissionAdditions)) {
    const [role] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const permission of list) {
      await tx
        .insert(rolePermissions)
        .values({
          id: demoId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
        })
        .onConflictDoNothing();
      permissionCount += 1;
    }
  }

  for (const key of SOURCE_KEYS) {
    await tx
      .insert(sourceTypes)
      .values({ id: demoId(`source:${key}`), orgId, key, name: SOURCE_NAMES[key] })
      .onConflictDoNothing();
  }

  await tx
    .insert(documentTypes)
    .values({
      id: demoId('document-type:resume'),
      orgId,
      key: 'resume',
      name: 'Resume',
      allowedMediaTypes: [...RESUME_MEDIA_TYPES],
      maxSizeBytes: RESUME_MAX_BYTES,
      readPermission: 'recruitment.application.read',
      retentionDays: 730,
    })
    .onConflictDoNothing();

  for (const [kind, template] of [
    ['requisition', 'REQ/{ENTITY}/{FY_SHORT}/{SEQ:4}'],
    ['application', 'APP/{FY_SHORT}/{SEQ:5}'],
  ] as const) {
    const [existing] = await tx
      .select({ id: sequenceFormats.id })
      .from(sequenceFormats)
      .where(and(eq(sequenceFormats.orgId, orgId), eq(sequenceFormats.kind, kind)));
    if (!existing) {
      await tx
        .insert(sequenceFormats)
        .values({ orgId, legalEntityId: null, kind, template, reset: 'yearly', yearStartMonth: 4 });
    }
  }

  // Workflow: department head, HR, then a director step when the seat's grade rank is at or
  // below the threshold. The threshold is data in the workflow, not code.
  const [workflow] = await tx
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(
      and(
        eq(approvalWorkflows.orgId, orgId),
        eq(approvalWorkflows.entityType, 'recruitment.requisition'),
        eq(approvalWorkflows.name, REQUISITION_WORKFLOW_NAME),
      ),
    );
  if (!workflow) {
    await insertWorkflowVersion(
      tx,
      orgId,
      {
        entityType: 'recruitment.requisition',
        name: REQUISITION_WORKFLOW_NAME,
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
      { id: demoId('workflow:recruitment.requisition:v2') },
    );
  }

  for (const t of templates) {
    const templateId = demoId(`jd-template:${t.name}`);
    await tx
      .insert(jdTemplates)
      .values({ id: templateId, orgId, name: t.name })
      .onConflictDoNothing();
    await tx
      .insert(jdTemplateVersions)
      .values({
        id: demoId(`jd-template:${t.name}:1`),
        orgId,
        templateId,
        version: 1,
        summary: t.summary,
        responsibilities: t.responsibilities,
        requirements: t.requirements,
      })
      .onConflictDoNothing();
  }

  await tx
    .insert(agencies)
    .values({
      id: demoId('agency:talent-partners'),
      orgId,
      name: 'Demo Talent Partners (invented)',
      contactName: 'Priya Demo-Agency',
      contactEmail: 'desk@talent.demo.solarhr.test',
      feeTerms:
        '8.33% of first-year fixed pay, payable 30 days after joining; replacement within 90 days.',
      feePercent: '8.33',
      agreementFrom: '2024-04-01',
      agreementTo: '2027-03-31',
    })
    .onConflictDoNothing();

  await seedDemoRequisitions(tx, orgId);
  return { permissions: permissionCount, workflowAdded: !workflow, templates: templates.length };
}

async function one<T>(rows: Promise<T[]>): Promise<T | undefined> {
  return (await rows)[0];
}

/** An approved requisition with a published opening, and a closed one from the past. */
async function seedDemoRequisitions(tx: Executor, orgId: string): Promise<void> {
  const byCode = async (code: string) =>
    one(
      tx
        .select({ id: positions.id })
        .from(positions)
        .where(and(eq(positions.orgId, orgId), eq(positions.code, code))),
    );
  const quality = await byCode('POS-0013');
  const design = await byCode('POS-0006');
  const dept = async (code: string) =>
    one(
      tx
        .select({ id: departments.id })
        .from(departments)
        .where(and(eq(departments.orgId, orgId), eq(departments.code, code))),
    );
  const grade = async (code: string) =>
    one(
      tx
        .select({ id: grades.id })
        .from(grades)
        .where(and(eq(grades.orgId, orgId), eq(grades.code, code))),
    );
  const loc = await one(
    tx
      .select({ id: locations.id, name: locations.name })
      .from(locations)
      .where(and(eq(locations.orgId, orgId), eq(locations.code, 'AMD-BR'))),
  );
  const qa = await dept('QA');
  const eng = await dept('ENG');
  const l6 = await grade('L6');
  const manager = await one(
    tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.orgId, orgId), eq(users.email, 'manager@demo.solarhr.test'))),
  );
  if (!quality || !design || !qa || !eng || !l6 || !loc) return;

  const approvedId = demoId('requisition:quality');
  await tx
    .insert(requisitions)
    .values({
      id: approvedId,
      orgId,
      number: 'REQ/DEMO/0001',
      positionId: quality.id,
      state: 'approved',
      reason: 'replacement',
      replacedLeftOn: '2026-09-30',
      title: 'Quality Engineer',
      departmentId: qa.id,
      gradeId: l6.id,
      locationId: loc.id,
      budgetMinPaise: 60000000n,
      budgetMaxPaise: 84000000n,
      targetJoinDate: '2027-01-15',
      justification: 'Replaces the engineer who left in September; site inspections are queuing.',
      hiringManagerUserId: manager?.id ?? null,
      decidedAt: new Date('2026-10-12T10:00:00+05:30'),
    })
    .onConflictDoNothing();
  await tx
    .insert(requisitions)
    .values({
      id: demoId('requisition:design-closed'),
      orgId,
      number: 'REQ/DEMO/0002',
      positionId: design.id,
      state: 'closed',
      reason: 'replacement',
      title: 'Design Engineer',
      departmentId: eng.id,
      gradeId: l6.id,
      locationId: loc.id,
      budgetMinPaise: 55000000n,
      budgetMaxPaise: 72000000n,
      targetJoinDate: '2026-06-01',
      justification: 'Earlier hire that was closed when the work moved to another team.',
      closeReason: 'Work moved to another team',
      closedAt: new Date('2026-07-20T10:00:00+05:30'),
    })
    .onConflictDoNothing();

  const openingId = demoId('opening:quality');
  await tx
    .insert(jobOpenings)
    .values({
      id: openingId,
      orgId,
      requisitionId: approvedId,
      positionId: quality.id,
      departmentId: qa.id,
      slug: 'quality-engineer-ahmedabad-demo',
      status: 'published',
      publicTitle: 'Quality Engineer',
      summary:
        'Join the quality team that inspects our solar plants before they are handed over. Site visits across Gujarat.',
      jdSource: 'seed',
      jdSummary:
        'Inspect installation work against the approved design and quality plan, and close out findings with the site teams.',
      jdResponsibilities: [
        'Carry out stage inspections on site and record findings with photographs',
        'Raise non-conformance reports and follow them to closure',
        'Check test results before handover',
      ],
      jdRequirements: 'Diploma or degree in Electrical or Mechanical engineering.',
      keyRequirements: [
        'Two or more years in construction or solar quality',
        'Comfortable travelling to sites',
      ],
      locationId: loc.id,
      locationLabel: loc.name,
      employmentType: 'full_time',
      experienceMinYears: 2,
      experienceMaxYears: 6,
      closesOn: '2027-12-31',
      showPay: false,
      publishedAt: new Date('2026-10-15T10:00:00+05:30'),
    })
    .onConflictDoNothing();
  const [jobBoard] = await tx
    .select({ id: sourceTypes.id })
    .from(sourceTypes)
    .where(and(eq(sourceTypes.orgId, orgId), eq(sourceTypes.key, 'job_board')));
  if (jobBoard) {
    await tx
      .insert(trackingLinks)
      .values({
        id: demoId('tracking:quality:board'),
        orgId,
        openingId,
        sourceTypeId: jobBoard.id,
        label: 'Demo job board',
        ref: 'demoboard',
      })
      .onConflictDoNothing();
  }
}
